#!/usr/bin/env bash
# Verifies the rendered Helm chart keeps the promises KubeLynx makes about
# itself: exactly one Deployment and one Service, no RBAC, no Kubernetes API
# token, and the Prometheus bearer token / Basic-auth password wired as
# rotatable file mounts that can't both be configured, plus the optional
# port-file ConfigMaps (absent by default, directory-mounted when set), and
# that a checkout's unreleased chart never defaults to a published image.
# Needs only `helm` — no cluster. Run from the repo root (or set CHART).
set -euo pipefail

CHART="${CHART:-charts/kubelynx}"
FAILED=false

fail() {
  echo "FAIL: $*"
  FAILED=true
}

# A checkout's chart (appVersion 0.0.0-dev) needs image.tag to render at all.
# Every other check sets one, so a render that must fail fails for the reason
# it's testing, not for the missing tag.
render() {
  helm template kubelynx "$CHART" --set image.tag=check "$@"
}

# helm's own error goes to stderr, right above the FAIL line.
if ! MANIFESTS=$(render); then
  echo "FAIL: chart doesn't render with default values"
  exit 1
fi

KINDS=$(grep -E '^kind:' <<<"$MANIFESTS" | sort -u || true)
if [[ "$KINDS" != $'kind: Deployment\nkind: Service' ]]; then
  fail "chart must render exactly a Deployment and a Service, got: $(tr '\n' ' ' <<<"$KINDS")"
fi
if [[ $(grep -cE '^kind:' <<<"$MANIFESTS") -ne 2 ]]; then
  fail "chart must render one object of each kind"
fi
if grep -qE '^kind: (ClusterRole|Role|ClusterRoleBinding|RoleBinding|ServiceAccount)$' <<<"$MANIFESTS"; then
  fail "chart renders RBAC or a ServiceAccount; KubeLynx needs no Kubernetes API access"
fi
if ! grep -q 'automountServiceAccountToken: false' <<<"$MANIFESTS"; then
  fail "pod must set automountServiceAccountToken: false"
fi
if grep -q -- '--prometheus-bearer-token-file' <<<"$MANIFESTS"; then
  fail "bearer token flag rendered without prometheus.bearerToken.existingSecret.name"
fi

if ! WITH_TOKEN=$(render --set prometheus.bearerToken.existingSecret.name=prom-token); then
  echo "FAIL: chart doesn't render with a bearer token Secret"
  exit 1
fi
if ! grep -q -- '--prometheus-bearer-token-file=/var/run/secrets/kubelynx/prometheus/token' <<<"$WITH_TOKEN"; then
  fail "bearer token flag missing when a Secret is referenced"
fi
if ! grep -q 'secretName: prom-token' <<<"$WITH_TOKEN"; then
  fail "bearer token Secret volume missing when a Secret is referenced"
fi
# kubelet never updates subPath mounts, which would break token rotation.
if grep -qE '^ *subPath:' <<<"$WITH_TOKEN"; then
  fail "bearer token is mounted with subPath; Secret rotation needs a directory mount"
fi

if grep -q -- '--prometheus-basic-auth' <<<"$MANIFESTS"; then
  fail "basic auth flags rendered with default values"
fi
if grep -q -- '--prometheus-basic-auth' <<<"$WITH_TOKEN"; then
  fail "basic auth flags rendered with only a bearer token configured"
fi
if grep -q 'prometheus-basic-auth' <<<"$WITH_TOKEN"; then
  fail "basic auth volume rendered with only a bearer token configured"
fi

if ! WITH_BASIC=$(render --set prometheus.basicAuth.username=root@example.com \
  --set prometheus.basicAuth.existingSecret.name=prom-basic-auth); then
  echo "FAIL: chart doesn't render with basic auth configured"
  exit 1
fi
if ! grep -q -- '"--prometheus-basic-auth-username=root@example.com"' <<<"$WITH_BASIC"; then
  fail "basic auth username flag missing when basic auth is configured"
fi
if ! grep -q -- '--prometheus-basic-auth-password-file=/var/run/secrets/kubelynx/prometheus-basic-auth/password' <<<"$WITH_BASIC"; then
  fail "basic auth password file flag missing when basic auth is configured"
fi
if ! grep -q 'secretName: prom-basic-auth' <<<"$WITH_BASIC"; then
  fail "basic auth Secret volume missing when basic auth is configured"
fi
if ! grep -q 'key: password' <<<"$WITH_BASIC"; then
  fail "basic auth Secret key must default to password"
fi
if grep -qE '^ *subPath:' <<<"$WITH_BASIC"; then
  fail "basic auth password is mounted with subPath; Secret rotation needs a directory mount"
fi
if grep -q -- '--prometheus-bearer-token-file' <<<"$WITH_BASIC"; then
  fail "bearer token flag rendered with only basic auth configured"
fi
if ! WITH_BASIC_KEY=$(render --set prometheus.basicAuth.username=root@example.com \
  --set prometheus.basicAuth.existingSecret.name=openobserve-credentials \
  --set prometheus.basicAuth.existingSecret.key=ZO_ROOT_USER_PASSWORD) \
  || ! grep -q 'key: ZO_ROOT_USER_PASSWORD' <<<"$WITH_BASIC_KEY"; then
  fail "basic auth Secret key isn't configurable"
fi

# Half-configured or ambiguous auth must fail at render time.
if render --set prometheus.basicAuth.username=root@example.com >/dev/null 2>&1; then
  fail "chart accepted prometheus.basicAuth.username without existingSecret.name"
fi
if render --set prometheus.basicAuth.existingSecret.name=prom-basic-auth >/dev/null 2>&1; then
  fail "chart accepted prometheus.basicAuth.existingSecret.name without username"
fi
if render --set prometheus.bearerToken.existingSecret.name=prom-token \
  --set prometheus.basicAuth.username=root@example.com \
  --set prometheus.basicAuth.existingSecret.name=prom-basic-auth >/dev/null 2>&1; then
  fail "chart accepted bearer token and basic auth together"
fi

# Optional port files: absent by default, rendered as directory-mounted
# ConfigMaps (no subPath) whose key matches the path the flag points at.
for needle in 'kind: ConfigMap' 'tcp-port-allowlist' 'protocol-ports' 'configMap:' '/var/run/kubelynx/'; do
  if grep -q -- "$needle" <<<"$MANIFESTS"; then
    fail "default render contains '$needle'; port file options must be opt-in"
  fi
done
for with in "$WITH_TOKEN" "$WITH_BASIC"; do
  if grep -qE 'kind: ConfigMap|port-allowlist|protocol-ports' <<<"$with"; then
    fail "port file wiring rendered when only auth is configured"
  fi
done

if ! WITH_TCP=$(render --set-json 'cardinality.tcpPortAllowlist={"tcp":["80",8081]}'); then
  echo "FAIL: chart doesn't render with cardinality.tcpPortAllowlist"
  exit 1
fi
if ! grep -q -- '--tcp-port-allowlist-file=/var/run/kubelynx/cardinality/tcp-port-allowlist.json' <<<"$WITH_TCP"; then
  fail "tcp allowlist flag missing when cardinality.tcpPortAllowlist is set"
fi
if ! grep -q 'mountPath: /var/run/kubelynx/cardinality$' <<<"$WITH_TCP"; then
  fail "tcp allowlist mountPath must be the directory of the flag's file"
fi
# Ports must reach the file as strings, whatever YAML typed them as.
if ! grep -qF '  tcp-port-allowlist.json: "{\"tcp\":[\"80\",\"8081\"]}"' <<<"$WITH_TCP"; then
  fail 'tcp allowlist ConfigMap data must be {"tcp":["80","8081"]} with ports as strings'
fi
if ! grep -qE '^ *- key: tcp-port-allowlist.json$' <<<"$WITH_TCP" \
  || ! grep -qE '^ *path: tcp-port-allowlist.json$' <<<"$WITH_TCP"; then
  fail "tcp allowlist volume must project ConfigMap key tcp-port-allowlist.json to that file name"
fi
if grep -qE '^ *subPath:' <<<"$WITH_TCP"; then
  fail "tcp allowlist is mounted with subPath; use a directory mount"
fi
if grep -q -- '--protocol-ports-file' <<<"$WITH_TCP" || grep -q 'kubelynx/protocol' <<<"$WITH_TCP"; then
  fail "protocol ports wiring rendered with only the tcp allowlist set"
fi
if [[ $(grep -c '^kind: ConfigMap$' <<<"$WITH_TCP") -ne 1 ]]; then
  fail "expected exactly one ConfigMap with only the tcp allowlist set"
fi

if ! WITH_PROTO=$(render --set-json 'protocol.ports={"http":["80","8081"],"grpc":["50052"]}'); then
  echo "FAIL: chart doesn't render with protocol.ports"
  exit 1
fi
if ! grep -q -- '--protocol-ports-file=/var/run/kubelynx/protocol/ports.json' <<<"$WITH_PROTO"; then
  fail "protocol ports flag missing when protocol.ports is set"
fi
if ! grep -q 'mountPath: /var/run/kubelynx/protocol$' <<<"$WITH_PROTO"; then
  fail "protocol ports mountPath must be the directory of the flag's file"
fi
if ! grep -qF '  ports.json: "{\"grpc\":[\"50052\"],\"http\":[\"80\",\"8081\"]}"' <<<"$WITH_PROTO"; then
  fail "protocol ports ConfigMap data must carry http and grpc lists as strings"
fi
if ! grep -qE '^ *- key: ports.json$' <<<"$WITH_PROTO" || ! grep -qE '^ *path: ports.json$' <<<"$WITH_PROTO"; then
  fail "protocol ports volume must project ConfigMap key ports.json to that file name"
fi
if grep -qE '^ *subPath:' <<<"$WITH_PROTO"; then
  fail "protocol ports are mounted with subPath; use a directory mount"
fi
if grep -q -- '--tcp-port-allowlist-file' <<<"$WITH_PROTO" || grep -q 'kubelynx/cardinality' <<<"$WITH_PROTO"; then
  fail "tcp allowlist wiring rendered with only protocol.ports set"
fi

# Sign-in and access rules: off by default, each behind its own switch.
for needle in '--auth-' '--access-rules-file' 'access-rules'; do
  if grep -q -- "$needle" <<<"$MANIFESTS"; then
    fail "default render contains '$needle'; sign-in and access rules must be opt-in"
  fi
done
PROXY=(--set auth.mode=proxy --set 'auth.proxy.trustedProxies={10.0.0.5/32,fd00::/8}')
if ! WITH_PROXY=$(render "${PROXY[@]}"); then
  fail "chart doesn't render with auth.mode=proxy"
fi
for arg in '--auth-mode=proxy' '"--auth-trusted-proxies=10.0.0.5/32,fd00::/8"' '"--auth-user-header=X-Forwarded-User"' \
  '"--auth-email-header=X-Forwarded-Email"' '"--auth-groups-header=X-Forwarded-Groups"'; do
  if ! grep -qF -- "- $arg" <<<"$WITH_PROXY"; then
    fail "auth.mode=proxy must pass $arg"
  fi
done
if grep -q 'access-rules' <<<"$WITH_PROXY"; then
  fail "access rules rendered without auth.access.enabled"
fi
if ! render "${PROXY[@]}" --set auth.proxy.groupsHeader= | grep -qF -- '- "--auth-groups-header="'; then
  fail "an empty auth.proxy.groupsHeader must reach the binary, whose own default isn't empty"
fi

# All --set-json: helm would apply a --set after the --set-json that spoils it.
OIDC=(--set-json 'auth.mode="oidc"' --set-json 'auth.oidc.issuerURL="https://idp.example.com/"'
  --set-json 'auth.oidc.clientID="kubelynx"' --set-json 'auth.oidc.clientSecret.existingSecret.name="idp"'
  --set-json 'auth.oidc.publicURL="https://kubelynx.example.com"')
if ! WITH_OIDC=$(render "${OIDC[@]}"); then
  fail "chart doesn't render with auth.mode=oidc"
fi
for arg in '--auth-mode=oidc' '"--auth-oidc-issuer-url=https://idp.example.com/"' '"--auth-oidc-client-id=kubelynx"' \
  '--auth-oidc-client-secret-file=/var/run/secrets/kubelynx/oidc/client-secret' \
  '"--auth-oidc-public-url=https://kubelynx.example.com"' '"--auth-oidc-scopes=openid,email,profile"' \
  '"--auth-oidc-username-claim=email"' '"--auth-oidc-groups-claim=groups"' '--auth-oidc-session-lifetime=8h'; do
  if ! grep -qF -- "- $arg" <<<"$WITH_OIDC"; then
    fail "auth.mode=oidc must pass $arg"
  fi
done
if ! grep -q 'mountPath: /var/run/secrets/kubelynx/oidc$' <<<"$WITH_OIDC" \
  || ! grep -q 'secretName: idp$' <<<"$WITH_OIDC" || ! grep -q 'path: client-secret$' <<<"$WITH_OIDC"; then
  fail "the client secret's flag and mount must point at the same file"
fi
if grep -qE '^ *subPath:' <<<"$WITH_OIDC"; then
  fail "the client secret is mounted with subPath; Secret rotation needs a directory mount"
fi
if grep -q 'oidc-ca' <<<"$WITH_OIDC"; then
  fail "a CA file is mounted without auth.oidc.ca.existingConfigMap.name"
fi
if grep -qE 'oidc|client-secret' <<<"$MANIFESTS$WITH_PROXY"; then
  fail "oidc settings rendered in another sign-in mode"
fi
if ! WITH_CA=$(render "${OIDC[@]}" --set auth.oidc.ca.existingConfigMap.name=corp-ca) \
  || ! grep -q -- '- --auth-oidc-ca-file=/var/run/kubelynx/oidc-ca/ca.crt$' <<<"$WITH_CA" \
  || ! grep -q 'mountPath: /var/run/kubelynx/oidc-ca$' <<<"$WITH_CA" || ! grep -q 'name: corp-ca$' <<<"$WITH_CA"; then
  fail "auth.oidc.ca must be mounted where its flag points"
fi
for bad in 'auth.oidc.issuerURL=""' 'auth.oidc.issuerURL="idp.example.com"' 'auth.oidc.clientID=""' 'auth.oidc.clientID=1234' \
  'auth.oidc.clientSecret.existingSecret.name=""' 'auth.oidc.publicURL=""' 'auth.oidc.publicURL="https://example.com/kubelynx"' \
  'auth.oidc.scopes=["email"]' 'auth.oidc.scopes=[]' 'auth.oidc.usernameClaim=""' 'auth.oidc.sessionLifetime="1 day"' \
  'auth.oidc.clientSecretValue="x"'; do
  if render "${OIDC[@]}" --set-json "$bad" >/dev/null 2>&1; then
    fail "chart accepted auth.mode=oidc with --set-json $bad"
  fi
done

TEAM='{"name":"payments","groups":["payments-devs"],"namespaces":["payments","payments-*"]}'
RULES=("${PROXY[@]}" --set auth.access.enabled=true)
if ! WITH_RULES=$(render "${RULES[@]}" --set 'auth.access.admins.groups={platform-team}' --set-json "auth.access.teams=[$TEAM]"); then
  fail "chart doesn't render with access rules"
fi
if ! grep -q -- '- --access-rules-file=/var/run/kubelynx/access/access-rules.json$' <<<"$WITH_RULES" \
  || ! grep -q 'mountPath: /var/run/kubelynx/access$' <<<"$WITH_RULES" \
  || ! grep -qE '^ *path: access-rules.json$' <<<"$WITH_RULES"; then
  fail "access rules flag and mount must point at the same file"
fi
# shellcheck disable=SC2016
if ! grep -qF '  access-rules.json: "{\"admins\":{\"groups\":[\"platform-team\"],\"users\":[]},\"defaultNamespaces\":[],\"otherNamespaces\":\"mask\",\"teams\":[{\"groups\":[\"payments-devs\"],\"name\":\"payments\",\"namespaces\":[\"payments\",\"payments-*\"]}]}"' <<<"$WITH_RULES"; then
  fail "access rules ConfigMap must hold the rules and nothing else"
fi
if ! grep -q 'checksum/access-rules:' <<<"$WITH_RULES"; then
  fail "the pod must roll when the access rules change"
fi
if grep -qE '^ *subPath:' <<<"$WITH_RULES"; then
  fail "access rules are mounted with subPath; use a directory mount"
fi

# Mistakes the binary would refuse at startup.
for bad in 'auth.mode="oidc"' 'auth.mode="proxy"' 'auth.access.enabled=true' 'auth.acess={}'; do
  if render --set-json "$bad" >/dev/null 2>&1; then
    fail "chart accepted --set-json $bad with sign-in off"
  fi
done
for bad in 'auth.proxy.userHeader=""' 'auth.proxy.trustedProxy=[]' \
  'auth.access.otherNamespaces="hide"' 'auth.access.admins.group=["x"]' 'auth.access.admins.users="x"' \
  'auth.access.admins.groups=[1234]' 'auth.access.defaultNamespaces=["*"]' 'auth.access.defaultNamespaces=["Demo"]' \
  "auth.access.teams=[$TEAM,$TEAM]" 'auth.access.teams=[{"groups":["g"],"namespaces":["x"]}]' \
  'auth.access.teams=[{"name":"a","namespaces":["x"]}]' 'auth.access.teams=[{"name":"a","groups":["g"]}]' \
  'auth.access.teams=[{"name":"a","groups":["g"],"namespace":["x"]}]' \
  'auth.access.teams=[{"name":"a","groups":["g"],"namespaces":["a*b"]}]'; do
  if render "${RULES[@]}" --set-json "$bad" >/dev/null 2>&1; then
    fail "chart accepted --set-json $bad"
  fi
done

if render "${PROXY[@]}" --set-string auth.access.enabled=false >/dev/null 2>&1; then
  fail "chart accepted the string \"false\", which counts as true in a template, for auth.access.enabled"
fi
# What `helm upgrade --reuse-values` from a chart without auth values sees.
if ! NO_OIDC=$(render --set auth.oidc=null) || [[ "$NO_OIDC" != "$MANIFESTS" ]]; then
  fail "without auth.oidc values the chart must render exactly its defaults"
fi
if ! NO_AUTH=$(render --set auth=null) || [[ "$NO_AUTH" != "$MANIFESTS" ]]; then
  fail "without any auth values the chart must render exactly its defaults"
fi

# Auth and both port files coexist, each as its own directory mount.
if ! WITH_ALL=$(render --set prometheus.basicAuth.username=root@example.com \
  --set prometheus.basicAuth.existingSecret.name=prom-basic-auth \
  --set-json 'cardinality.tcpPortAllowlist={"tcp":["80"]}' \
  --set-json 'protocol.ports={"http":["80"],"grpc":[]}'); then
  fail "chart doesn't render with auth and both port files"
else
  if [[ $(grep -cE '^ *mountPath:' <<<"$WITH_ALL") -ne 3 ]]; then
    fail "expected three independent mounts (basic auth, cardinality, protocol)"
  fi
  if grep -qE '^ *subPath:' <<<"$WITH_ALL"; then
    fail "combined render uses subPath"
  fi
fi

# A typo'd key would be silently ignored by the binary; fail the render.
if render --set-json 'cardinality.tcpPortAllowlist={"tpc":["80"]}' >/dev/null 2>&1; then
  fail "chart accepted an unknown key in cardinality.tcpPortAllowlist"
fi
if render --set-json 'protocol.ports={"htp":["80"]}' >/dev/null 2>&1; then
  fail "chart accepted an unknown key in protocol.ports"
fi
if render --set-json 'protocol.ports={"http":"80"}' >/dev/null 2>&1; then
  fail "chart accepted a non-list protocol.ports.http"
fi

# Values the chart must reject at render time rather than crash-loop on.
for bad in 'prometheus.url=' 'refreshInterval=abc' 'refreshInterval=30' \
  'namespaceWarnThreshold=-1' 'namespaceWarnThreshold=abc' 'namespaceWarnThreshold=1.5' \
  'flowSeriesBudget=-1' 'flowSeriesBudget=abc' 'flowSeriesBudget=1.5' \
  'errorWarnPercent=0' 'errorWarnPercent=-1' 'errorWarnPercent=abc' 'errorWarnPercent=6' \
  'errorCriticalPercent=101' 'errorCriticalPercent=abc' \
  'logLevel=trace' 'logLevel=DEBUG' 'logLevel='; do
  if render --set "$bad" >/dev/null 2>&1; then
    fail "chart accepted --set $bad"
  fi
done
if ! render --set refreshInterval=1m30s >/dev/null 2>&1; then
  fail "chart rejected --set refreshInterval=1m30s"
fi

if ! grep -q -- '- --namespace-warn-threshold=6$' <<<"$MANIFESTS"; then
  fail "default render must pass --namespace-warn-threshold=6"
fi
if ! render --set namespaceWarnThreshold=0 | grep -q -- '- --namespace-warn-threshold=0$'; then
  fail "namespaceWarnThreshold=0 (warning off) must render --namespace-warn-threshold=0"
fi
if ! grep -q -- '- --error-warn-percent=1$' <<<"$MANIFESTS" || ! grep -q -- '- --error-critical-percent=5$' <<<"$MANIFESTS"; then
  fail "default render must pass --error-warn-percent=1 and --error-critical-percent=5"
fi
if ! render --set errorWarnPercent=0.5 --set errorCriticalPercent=2.5 | grep -q -- '- --error-warn-percent=0.5$'; then
  fail "errorWarnPercent=0.5 must render --error-warn-percent=0.5"
fi
if ! grep -q -- '- --flow-series-budget=1000$' <<<"$MANIFESTS"; then
  fail "default render must pass --flow-series-budget=1000"
fi
if ! render --set flowSeriesBudget=0 | grep -q -- '- --flow-series-budget=0$'; then
  fail "flowSeriesBudget=0 (check off) must render --flow-series-budget=0"
fi
if ! grep -q -- '- --log-level=info$' <<<"$MANIFESTS"; then
  fail "default render must pass --log-level=info"
fi
if ! render --set logLevel=debug | grep -q -- '- --log-level=debug$'; then
  fail "logLevel=debug must render --log-level=debug"
fi

# Image: an unreleased chart must not fall back to a published image, which
# may not know the flags this chart passes (#109); a released one must.
if ! grep -q 'image: "ghcr.io/rafaelpissolatto/kubelynx:check"' <<<"$MANIFESTS"; then
  fail "image.tag must set the image tag"
fi
if [[ "$(helm show chart "$CHART" | sed -n 's/^appVersion: *//p' | tr -d '"')" != "0.0.0-dev" ]]; then
  fail "Chart.yaml appVersion must be the 0.0.0-dev placeholder; releases stamp the real one"
fi
if NO_TAG=$(helm template kubelynx "$CHART" 2>&1); then
  fail "unreleased chart (appVersion 0.0.0-dev) rendered without image.tag"
elif ! grep -q 'make deploy-kubelynx' <<<"$NO_TAG"; then
  fail "missing-image.tag error must point to make deploy-kubelynx, got: $NO_TAG"
fi
STAMPED_DIR=$(mktemp -d)
trap 'rm -rf "$STAMPED_DIR"' EXIT
helm package "$CHART" --version 9.8.7 --app-version 9.8.7 --destination "$STAMPED_DIR" >/dev/null
if ! STAMPED=$(helm template kubelynx "$STAMPED_DIR/kubelynx-9.8.7.tgz"); then
  fail "a released chart (helm package --app-version) must render without image.tag"
elif ! grep -q 'image: "ghcr.io/rafaelpissolatto/kubelynx:9.8.7"' <<<"$STAMPED"; then
  fail "a released chart must default to its own image, ghcr.io/rafaelpissolatto/kubelynx:9.8.7"
fi

if [[ "$FAILED" == "true" ]]; then
  exit 1
fi
echo "PASS: chart renders one Deployment + one Service, no RBAC, and wires bearer/basic auth, sign-in, access rules, the refresh interval, the namespace warn threshold, the flow series budget and the log level correctly, and only defaults the image tag on a released chart."
