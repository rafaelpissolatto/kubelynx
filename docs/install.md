# Install

KubeLynx reads traffic metrics from a Prometheus you already run, or one you set up below. Start from what you have:

| You have | Go to |
| --- | --- |
| Nothing yet | [Start from nothing](#start-from-nothing) |
| Prometheus, but no traffic metrics | [Prometheus only](#prometheus-only) |
| Prometheus and Beyla | [Prometheus and Beyla](#prometheus-and-beyla) |
| Prometheus and Istio | [Prometheus and Istio](#prometheus-and-istio) |
| Thanos, Mimir, OpenObserve or Grafana Cloud | [A hosted or remote Prometheus API](#a-hosted-or-remote-prometheus-api) |

Every path ends at [Is it working?](#is-it-working). The commands pin the release they were [tested with](#tested-versions). For a newer one, change `KUBELYNX_VERSION` (or `--version`) to one from the [releases page](https://github.com/rafaelpissolatto/kubelynx/releases).

## Start from nothing

Three installs, then a port-forward. The Prometheus is small (6 hours of retention, 512 MiB memory limit, no persistent volume): enough to evaluate KubeLynx, but not a production setup.

1. Install Prometheus and kube-state-metrics, with the values from the dev lab:

   ```sh
   export KUBELYNX_VERSION=0.12.3
   helm install prometheus kube-prometheus-stack \
     --repo https://prometheus-community.github.io/helm-charts --version 96.2.1 \
     -n monitoring --create-namespace \
     -f https://raw.githubusercontent.com/rafaelpissolatto/kubelynx/v$KUBELYNX_VERSION/dev/prometheus/values.yaml \
     --set grafana.enabled=false --set nodeExporter.enabled=false
   ```

2. Install Beyla, with the recommended cardinality profile:

   ```sh
   BEYLA=https://raw.githubusercontent.com/rafaelpissolatto/kubelynx/v$KUBELYNX_VERSION/dev/beyla
   kubectl apply -f $BEYLA/00-rbac.yaml -f $BEYLA/10-configmap.yaml \
     -f $BEYLA/20-daemonset.yaml -f $BEYLA/30-service-servicemonitor.yaml
   ```

3. Install KubeLynx:

   ```sh
   helm install kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version $KUBELYNX_VERSION \
     -n kubelynx --create-namespace \
     --set prometheus.url=http://prometheus-operated.monitoring.svc:9090
   ```

4. Forward its port, then open `http://localhost:8080/?namespace=all`:

   ```sh
   kubectl port-forward -n kubelynx svc/kubelynx 8080:80
   ```

Beyla runs a privileged pod with host networking and the host PID namespace on every node, so the namespace's Pod Security level must allow `privileged`.

An idle cluster has little traffic to draw. To add a small client and server, apply the lab's demo (remove it with `kubectl delete -f` and the same URL):

```sh
kubectl apply -f https://raw.githubusercontent.com/rafaelpissolatto/kubelynx/v$KUBELYNX_VERSION/dev/beyla/40-demo-traffic.yaml
```

Next: [Is it working?](#is-it-working)

## Prometheus only

Install Beyla, get your Prometheus to scrape it, then install KubeLynx.

**1. Beyla.** The manifests hardcode the `monitoring` namespace. Set `NS` to an existing namespace, usually the one Prometheus runs in, and `sed` rewrites them:

```sh
export KUBELYNX_VERSION=0.12.3
export NS=monitoring
for f in 00-rbac 10-configmap 20-daemonset 30-service-servicemonitor; do
  curl -fsSL https://raw.githubusercontent.com/rafaelpissolatto/kubelynx/v$KUBELYNX_VERSION/dev/beyla/$f.yaml |
    sed "s/namespace: monitoring/namespace: $NS/" | kubectl apply -f -
done
```

**2. The ServiceMonitor label.** By default, kube-prometheus-stack only scrapes ServiceMonitors labelled with its own Helm release. Beyla's has no such label, so Prometheus ignores it without an error. See what yours selects:

```sh
kubectl get prometheus -A -o custom-columns='NAMESPACE:.metadata.namespace,NAME:.metadata.name,SELECTOR:.spec.serviceMonitorSelector,NAMESPACES:.spec.serviceMonitorNamespaceSelector'
```

If `SELECTOR` is `map[matchLabels:map[release:prometheus]]`, add that label, with your own value:

```sh
kubectl label servicemonitor beyla -n $NS release=prometheus
```

If `SELECTOR` is `map[]`, every ServiceMonitor is selected and there's nothing to add. If it's `<none>`, none are, so set a `serviceMonitorSelector` on your Prometheus first. If `NAMESPACES` isn't `map[]`, `$NS` must match it too.

**No Prometheus Operator?** The last manifest then fails with `no matches for kind "ServiceMonitor"`, but its Service is created. Skip the label and add a scrape job to your Prometheus configuration, with your namespace in the name:

```yaml
scrape_configs:
  - job_name: beyla
    scrape_interval: 15s
    dns_sd_configs:
      - names: [beyla.monitoring.svc.cluster.local]
        type: A
        port: 9090
```

**3. KubeLynx.** Follow [Install KubeLynx](#install-kubelynx), then [Is it working?](#is-it-working)

## Prometheus and Beyla

Check that your Beyla exports what KubeLynx needs before you [install it](#install-kubelynx). Run these in Prometheus:

| Query | You want |
| --- | --- |
| `count(beyla_network_flow_bytes_total{k8s_src_namespace!="",k8s_src_owner_name!="",k8s_src_owner_type!="",k8s_dst_namespace!="",k8s_dst_owner_name!="",k8s_dst_owner_type!="",transport!="",dst_port!="",direction!=""})` | A number. An empty result means network metrics are off, or labels are missing |
| `count(beyla_network_flow_bytes_total)` | A number that stays steady. If it keeps climbing, `dst_port` holds ephemeral ports |

Both are fixed by the [cardinality profile](operations/beyla-cardinality.md#recommended-default-profile).

**If you installed the `grafana/beyla` Helm chart**, its default values drop every flow to or from a workload named `kube*` or `*prometheus*` (among others), KubeLynx included. Helm merges your values into those defaults, so the filter stays until you set it to `null`. By default the chart also runs in application mode, with no Service or ServiceMonitor to scrape. Put the profile under `config.data` and add:

```yaml
preset: network
service:
  enabled: true
serviceMonitor:
  enabled: true
  additionalLabels:
    release: prometheus   # what your Prometheus selects
config:
  data:
    filter:
      network:
        k8s_src_owner_name: null
        k8s_dst_owner_name: null
```

Then [install KubeLynx](#install-kubelynx) and check: [Is it working?](#is-it-working)

## Prometheus and Istio

You don't need Beyla. KubeLynx reads the standard Istio metrics: `istio_tcp_sent_bytes_total` and `istio_tcp_received_bytes_total`, plus `istio_requests_total` for HTTP and gRPC. In ambient mode, only waypoints report `istio_requests_total`; without one you get TCP edges only.

**1. Check that Prometheus has them:** `count(istio_tcp_sent_bytes_total)` and `count(istio_requests_total)`. If they're empty and you run the Prometheus Operator, start from the lab's PodMonitor. It hardcodes the `monitoring` namespace and the lab's mesh namespaces, so list your own (`istio-system`, plus every namespace with a waypoint):

```sh
export KUBELYNX_VERSION=0.12.3
export NS=monitoring
curl -fsSL https://raw.githubusercontent.com/rafaelpissolatto/kubelynx/v$KUBELYNX_VERSION/dev/istio/podmonitor.yaml |
  sed -e "s/namespace: monitoring/namespace: $NS/" \
      -e 's/matchNames: .*/matchNames: [istio-system, my-namespace]/' | kubectl apply -f -
kubectl label podmonitor istio -n $NS release=prometheus
```

The label is for a Prometheus that selects PodMonitors by Helm release (`podMonitorSelector`), the same default as for [ServiceMonitors](#prometheus-only). Use your own value, or skip it if yours selects everything.

**2. [Install KubeLynx](#install-kubelynx)**. Without Beyla's metrics, the UI opens on Istio. With both, it opens on Beyla and shows a switch.

**Optional: kube-state-metrics**, scraped with `honor_labels: true` (kube-prometheus-stack does this), so Istio workloads show their kind ([details](architecture/telemetry-sources.md#workload-kind-from-kube-state-metrics)).

Next: [Is it working?](#is-it-working)

## A hosted or remote Prometheus API

KubeLynx only needs the Prometheus query API, so Thanos, Mimir, OpenObserve and Grafana Cloud should work too, though this path hasn't been run end to end. Get Beyla or Istio metrics into it as you do your other metrics, point `prometheus.url` at the base URL (everything before `/api/v1/query`, including any prefix such as Mimir's `/prometheus`), and set up [authentication](#prometheus-authentication). A multi-tenant Mimir that needs an `X-Scope-OrgID` header isn't supported yet.

## Install KubeLynx

KubeLynx ships as a single container image: the Go backend serves the API and the embedded frontend ([ADR 0001](adr/0001-single-image-packaging.md)). The Helm chart installs one Deployment and one Service. Each release publishes both to GHCR under the same version: chart `X.Y.Z` runs image `ghcr.io/rafaelpissolatto/kubelynx:X.Y.Z`.

```sh
helm install kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version 0.12.3 \
  -n kubelynx --create-namespace \
  --set prometheus.url=http://prometheus-operated.monitoring.svc:9090
kubectl port-forward -n kubelynx svc/kubelynx 8080:80
```

Then open `http://localhost:8080/?namespace=all`.

`prometheus-operated` is the Service the Prometheus Operator creates in the namespace of each Prometheus. Change `monitoring` to that namespace, or use your own Prometheus URL.

## Is it working?

Give it a few minutes after the install: Prometheus has to pick up the new target and scrape it a few times before rates appear.

**1. Prometheus has the metrics.** Run the query for your source in Prometheus. A number is good, an empty result isn't.

| Source | Query | If it's empty |
| --- | --- | --- |
| Beyla | `count(beyla_network_flow_bytes_total)` | Run `up{job="beyla"}`. Empty: Prometheus doesn't scrape Beyla ([ServiceMonitor label](#prometheus-only)). `0`: the scrape fails. `1`: Beyla is scraped but exports no flows, so check its logs and `network.enable` |
| Istio, HTTP and gRPC | `count(istio_requests_total)` | No waypoint, or it isn't scraped ([PodMonitor](#prometheus-and-istio)) |
| Istio, TCP | `count(istio_tcp_sent_bytes_total)` | ztunnel isn't scraped, or no namespace is enrolled in the mesh |

With the Prometheus Operator, you can run it without a port-forward. Change `monitoring` to your Prometheus's namespace:

```sh
kubectl get --raw '/api/v1/namespaces/monitoring/services/prometheus-operated:9090/proxy/api/v1/query?query=count(beyla_network_flow_bytes_total)'
```

**2. KubeLynx sees them.** With the port-forward running, `sources` lists each source that has data:

```sh
curl -s localhost:8080/api/sources
# {"sources":["beyla"],"default":"beyla"}
```

**3. The UI draws them.** Open `http://localhost:8080/?namespace=all` (with both sources, add `&source=istio` for Istio). You should see workloads grouped by namespace, with edges between them. Without `?namespace=all`, the UI starts on the `default` namespace, which often has little or no traffic.

If not, look up the message you see in [Troubleshooting](operations/troubleshooting.md#what-the-ui-shows).

### Tested versions

[Start from nothing](#start-from-nothing), [Prometheus only](#prometheus-only) and [Prometheus and Istio](#prometheus-and-istio) were run end to end on a single-node kind cluster (arm64, Linux 6.8), and the `grafana/beyla` chart with the values above, using:

| Component | Version |
| --- | --- |
| Kubernetes | v1.37.0 |
| KubeLynx chart and image | 0.12.3 |
| kube-prometheus-stack | 96.2.1 (Prometheus v3.17.0) |
| Beyla | 3.28.0 |
| `grafana/beyla` chart | 1.16.22, with Beyla 3.28.0 and 3.46.0 |
| Istio, ambient mode | 1.31.4 |
| Helm | 4.3.2 |

## Install from a checkout

To install from a checkout, point Helm at the local chart. A checkout's chart is unreleased (`appVersion` `0.0.0-dev`), so it has no image of its own and won't render until you set `image.tag`. In the dev cluster, `make deploy-kubelynx` builds the local code and sets it for you. Elsewhere, pass a published version, and make sure that image accepts every flag the checked-out chart passes:

```sh
helm install kubelynx ./charts/kubelynx -n kubelynx --create-namespace \
  --set image.tag=X.Y.Z \
  --set prometheus.url=http://prometheus-operated.monitoring.svc:9090
```

## Prometheus authentication

If your Prometheus (or Thanos/Mimir) needs a bearer token, put it in a Secret and reference it. It's mounted as a file and re-read on every request, so rotating the Secret needs no restart:

```sh
kubectl create secret generic prom-token -n kubelynx --from-literal=token=<token>
helm upgrade kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z -n kubelynx --reuse-values \
  --set prometheus.bearerToken.existingSecret.name=prom-token
```

If it needs HTTP Basic auth instead (OpenObserve, Grafana Cloud, or a Prometheus behind an auth gateway), put the password in a Secret and set the username. The password is mounted the same way, so rotation needs no restart. Bearer and Basic auth can't both be set, and the chart refuses to render with only one of `username` and `existingSecret.name`:

```sh
kubectl create secret generic prom-basic-auth -n kubelynx --from-file=password=./password
helm upgrade kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z -n kubelynx --reuse-values \
  --set prometheus.basicAuth.username=root@example.com \
  --set prometheus.basicAuth.existingSecret.name=prom-basic-auth
```

## Sign-in and team access

Both are off by default. There are two ways to sign users in, and either can limit each team to its own namespaces:

- **[Built-in sign-in](#built-in-sign-in):** KubeLynx talks to your OpenID Connect provider itself. Choose this if you have no login proxy.
- **[A login proxy](#a-login-proxy)** such as [oauth2-proxy](https://oauth2-proxy.github.io/oauth2-proxy/): choose this if you already run one. It needs a NetworkPolicy.

The UI then shows who is signed in, opens on a namespace they can see, and offers to sign in again when their session ends.

### Built-in sign-in

**1. Register KubeLynx with your provider** as a confidential web application, with the redirect URI `https://<your KubeLynx address>/auth/callback`. Then store its client secret:

```sh
kubectl create secret generic kubelynx-oidc -n kubelynx --from-file=client-secret=./client-secret.txt
```

**2. Turn on sign-in**, in a values file:

```yaml
auth:
  mode: oidc
  oidc:
    issuerURL: https://idp.example.com   # exactly as the provider names itself
    clientID: kubelynx
    clientSecret:
      existingSecret:
        name: kubelynx-oidc
    publicURL: https://kubelynx.example.com
  access:
    enabled: true          # leave out to let everyone who can sign in see everything
    admins:
      groups: [platform-team]
    teams:
      - name: payments
        groups: [payments-devs]
        namespaces: [payments, "payments-*"]
```

```sh
helm upgrade kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z -n kubelynx \
  --reset-then-reuse-values -f auth-values.yaml
```

**3. Let the pod out.** Until now KubeLynx only connected to Prometheus. If a NetworkPolicy or a firewall limits its outgoing traffic, also allow DNS and the identity provider's address, usually port 443. For a provider with a private certificate authority, set `auth.oidc.ca.existingConfigMap.name`.

**4. Open KubeLynx at `publicURL`.** Signing in only works at that address, so a `kubectl port-forward` doesn't get in. Serve it over `https`: without that, anyone on the network path can take over a session.

What to know about some providers:

- **Dex:** add `groups` to `auth.oidc.scopes`.
- **Microsoft Entra ID:**
  - Use your own tenant's issuer, `https://login.microsoftonline.com/<tenant ID>/v2.0`, and add the `email` and `groups` claims to the app's ID token.
  - Groups arrive as **object IDs**, so list those in the rules, not names.
  - For someone in more than 200 groups, Entra leaves the groups out. KubeLynx logs it and treats them as being in none. [Microsoft's fix](https://learn.microsoft.com/en-us/security/zero-trust/develop/configure-tokens-group-claims-app-roles) is **Groups assigned to the application**, which counts direct members only.
  - Give access by group, not by email: Microsoft says never to [use the `email` claim for authorization](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference). To list people one by one, set `usernameClaim: oid` and list their object IDs.
- **Google** has [no groups claim](https://dexidp.io/docs/connectors/google/). Put Dex in between, or list people by email under `users`. Without access rules, anyone Google lets sign in to your app sees everything, so make the app internal to your organisation.

To try this in the [development lab](contributing/development.md), run `make deploy-oidc`.

### A login proxy

**1. Point the proxy at KubeLynx.** For oauth2-proxy 7.13.0 or later, on top of your provider's settings:

```
--upstream=http://kubelynx.kubelynx.svc:80
--scope=openid email profile groups
--api-route=^/api/
```

oauth2-proxy sends the headers KubeLynx expects by default. `--api-route` makes an expired session a `401` for the UI's requests rather than a sign-in page. How groups get into the token depends on your provider.

**2. Turn on sign-in**, in a values file:

```yaml
auth:
  mode: proxy
  proxy:
    # Where the proxy connects from. A pod's address changes when it restarts,
    # so this is usually your cluster's pod range.
    trustedProxies: ["10.244.0.0/16"]
  access:
    enabled: true          # leave out to let every signed-in user see everything
    admins:
      groups: [platform-team]
    teams:
      - name: payments
        groups: [payments-devs]
        namespaces: [payments, "payments-*"]
```

```sh
helm upgrade kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z -n kubelynx \
  --reset-then-reuse-values -f auth-values.yaml
```

Every rule is described in [configuration.md](configuration.md#access-rules).

**3. Let only the proxy in.** This step isn't optional. **Without it, any pod in `trustedProxies` can send its own headers and be an admin.** Adjust the namespace and label to your proxy's:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: kubelynx-from-login-proxy
  namespace: kubelynx
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/name: kubelynx
  policyTypes: [Ingress]
  ingress:
    - from:
        # Keep both selectors in one entry: as two, each lets pods in on its own.
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: login-proxy
          podSelector:
            matchLabels:
              app: oauth2-proxy
      ports:
        - port: http
```

**4. Check that it's enforced.** Some network plugins accept a NetworkPolicy and ignore it. From any other pod, this must time out:

```sh
kubectl run policy-probe --rm -i --restart=Never --image=curlimages/curl:8.17.0 --command -- \
  curl -sS -m 5 http://kubelynx.kubelynx.svc/healthz
```

A `kubectl port-forward` to KubeLynx still opens the UI, but gets `401` for its data. To try all of this in the [development lab](contributing/development.md), run `make deploy-login-proxy`.

The sign-in page itself belongs to your identity provider, and KubeLynx can't style it. If you run them yourself, [Dex](https://dexidp.io/docs/) and [oauth2-proxy](https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview) have settings for their pages' name and logo: `frontend` in Dex's config, and `--custom-sign-in-logo`, `--banner` and `--footer` in oauth2-proxy.

## Tuning ports

To tune which TCP ports keep their own edge, or which ports count as HTTP/gRPC, set them inline. The chart writes them to a ConfigMap and mounts it for the matching flag, and the pod restarts when they change. A list you set replaces the built-in one, so include every port you want:

```sh
helm upgrade kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z -n kubelynx --reuse-values \
  --set-json 'cardinality.tcpPortAllowlist={"tcp":["80","443","8080","5432"]}' \
  --set-json 'protocol.ports={"http":["80","8081"],"grpc":["50052"]}'
```

## All values

Every value, with its default, is in the [chart values reference](../charts/kubelynx/README.md). To see them for one release, run `helm show values oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z`.

## Security

KubeLynx needs **no Kubernetes RBAC**: it only talks to Prometheus (and to your identity provider, with built-in sign-in), so the chart creates no ServiceAccount, Role or ClusterRole and mounts no API token into the pod. It also has **no sign-in by default**. Before exposing it beyond the cluster network, put it behind your ingress auth or a NetworkPolicy, or turn on [sign-in](#sign-in-and-team-access).

The full model is in [architecture/security.md](architecture/security.md).
