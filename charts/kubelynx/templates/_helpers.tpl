{{- define "kubelynx.name" -}}
{{- .Chart.Name | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Release-qualified name; collapses to the release name when it already
contains the chart name (e.g. `helm install kubelynx ...` → "kubelynx").
*/}}
{{- define "kubelynx.fullname" -}}
{{- if contains .Chart.Name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name .Chart.Name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}

{{- define "kubelynx.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "kubelynx.selectorLabels" -}}
app.kubernetes.io/name: {{ include "kubelynx.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "kubelynx.labels" -}}
helm.sh/chart: {{ include "kubelynx.chart" . }}
{{ include "kubelynx.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
JSON for a port-list file. Args: [values-dict, allowed-keys, values-path].
Every key must hold a list; entries are stringified because the binary's JSON
structs want strings ("8081") and YAML would otherwise hand them numbers.
Unknown keys fail the render: the binary silently ignores them, so a typo
would leave the built-in defaults in place.
*/}}
{{- define "kubelynx.portsJSON" -}}
{{- $cfg := index . 0 }}
{{- $allowed := index . 1 }}
{{- $path := index . 2 }}
{{- $out := dict }}
{{- range $key, $ports := $cfg }}
{{- if not (has $key $allowed) }}
{{- fail (printf "%s: unknown key %q; allowed keys: %s" $path $key (join ", " $allowed)) }}
{{- end }}
{{- if not (kindIs "slice" $ports) }}
{{- fail (printf "%s.%s must be a list of ports" $path $key) }}
{{- end }}
{{- $list := list }}
{{- range $ports }}
{{- $list = append $list (toString .) }}
{{- end }}
{{- $_ := set $out $key $list }}
{{- end }}
{{- toJson $out }}
{{- end }}

{{- define "kubelynx.tcpPortAllowlistJSON" -}}
{{- include "kubelynx.portsJSON" (list .Values.cardinality.tcpPortAllowlist (list "tcp") "cardinality.tcpPortAllowlist") }}
{{- end }}

{{- define "kubelynx.protocolPortsJSON" -}}
{{- include "kubelynx.portsJSON" (list .Values.protocol.ports (list "http" "grpc") "protocol.ports") }}
{{- end }}

{{/*
Fails unless the value is a list of non-empty strings. Args: [value, path].
Unquoted YAML such as 1234 is a number, which the binary refuses.
*/}}
{{- define "kubelynx.checkStrings" -}}
{{- $path := index . 1 }}
{{- if not (kindIs "slice" (index . 0)) }}
{{- fail (printf "%s must be a list" $path) }}
{{- end }}
{{- range index . 0 }}
{{- if or (not (kindIs "string" .)) (not .) }}
{{- fail (printf "%s must hold non-empty strings, got %v (quote numbers)" $path .) }}
{{- end }}
{{- end }}
{{- end }}

{{/* Fails on a key that isn't allowed. Args: [dict, allowed-keys, path]. */}}
{{- define "kubelynx.checkKeys" -}}
{{- $allowed := index . 1 }}
{{- $path := index . 2 }}
{{- if not (kindIs "map" (index . 0)) }}
{{- fail (printf "%s must be a map" $path) }}
{{- end }}
{{- range $key, $_ := index . 0 }}
{{- if not (has $key $allowed) }}
{{- fail (printf "%s: unknown key %q; allowed keys: %s" $path $key (join ", " $allowed)) }}
{{- end }}
{{- end }}
{{- end }}

{{/* Args: [list, path]. Same patterns as internal/access/rules.go. */}}
{{- define "kubelynx.checkNamespaces" -}}
{{- $path := index . 1 }}
{{- include "kubelynx.checkStrings" . }}
{{- range index . 0 }}
{{- if eq . "*" }}
{{- fail (printf "%s: \"*\" would match every namespace; list who should see everything under auth.access.admins" $path) }}
{{- end }}
{{- if not (regexMatch "^[a-z0-9]([-a-z0-9]{0,62}\\*|([-a-z0-9]{0,61}[a-z0-9])?)$" .) }}
{{- fail (printf "%s: %q must be a namespace name, or a prefix ending in \"*\"" $path .) }}
{{- end }}
{{- end }}
{{- end }}

{{/*
The auth values as JSON. `helm upgrade --reuse-values` from an older release
has none at all, or none for oidc: sign-in stays as it was then, too.
*/}}
{{- define "kubelynx.auth" -}}
{{- $auth := .Values.auth | default (dict "mode" "none" "access" (dict "enabled" false) "proxy" dict) }}
{{- toJson (merge (dict "oidc" ($auth.oidc | default dict)) $auth) }}
{{- end }}

{{/*
Fails on auth values the binary would refuse at startup, so that a mistake
stops the upgrade rather than crash-looping the new pod.
*/}}
{{- define "kubelynx.checkAuth" -}}
{{- $auth := include "kubelynx.auth" . | fromJson }}
{{- include "kubelynx.checkKeys" (list $auth (list "mode" "proxy" "oidc" "access") "auth") }}
{{- include "kubelynx.checkKeys" (list $auth.proxy (list "trustedProxies" "userHeader" "emailHeader" "groupsHeader") "auth.proxy") }}
{{- include "kubelynx.checkKeys" (list $auth.oidc (list "issuerURL" "clientID" "clientSecret" "publicURL" "scopes" "usernameClaim" "groupsClaim" "sessionLifetime" "ca") "auth.oidc") }}
{{- if not (has $auth.mode (list "none" "proxy" "oidc")) }}
{{- fail (printf "auth.mode must be none, proxy or oidc, got %q" (toString $auth.mode)) }}
{{- end }}
{{- if eq $auth.mode "proxy" }}
{{- include "kubelynx.checkStrings" (list $auth.proxy.trustedProxies "auth.proxy.trustedProxies") }}
{{- if not $auth.proxy.trustedProxies }}
{{- fail "auth.mode is proxy but auth.proxy.trustedProxies is empty; list the CIDRs the login proxy connects from" }}
{{- end }}
{{- if not $auth.proxy.userHeader }}
{{- fail "auth.mode is proxy but auth.proxy.userHeader is empty" }}
{{- end }}
{{- end }}
{{- if eq $auth.mode "oidc" }}
{{- $oidc := $auth.oidc }}
{{- range $key := list "issuerURL" "clientID" "publicURL" "usernameClaim" }}
{{- $value := get $oidc $key }}
{{- if or (not (kindIs "string" $value)) (not $value) }}
{{- fail (printf "auth.mode is oidc but auth.oidc.%s is empty or not a string" $key) }}
{{- end }}
{{- end }}
{{- if not (dig "existingSecret" "name" "" ($oidc.clientSecret | default dict)) }}
{{- fail "auth.mode is oidc but auth.oidc.clientSecret.existingSecret.name is empty; create a Secret holding the client secret and name it there" }}
{{- end }}
{{- if not (regexMatch "^https?://[^/?#@]+" $oidc.issuerURL) }}
{{- fail (printf "auth.oidc.issuerURL must start with https:// or http://, got %q" $oidc.issuerURL) }}
{{- end }}
{{- if not (regexMatch "^https?://[^/?#@]+/?$" $oidc.publicURL) }}
{{- fail (printf "auth.oidc.publicURL must be an address without a path, such as https://kubelynx.example.com, got %q" $oidc.publicURL) }}
{{- end }}
{{- include "kubelynx.checkStrings" (list $oidc.scopes "auth.oidc.scopes") }}
{{- if not (has "openid" $oidc.scopes) }}
{{- fail "auth.oidc.scopes must include openid" }}
{{- end }}
{{- if not (regexMatch "^([0-9]+(\\.[0-9]+)?(s|m|h))+$" (toString $oidc.sessionLifetime)) }}
{{- fail (printf "auth.oidc.sessionLifetime must be a Go duration such as 8h or 30m, got %q" (toString $oidc.sessionLifetime)) }}
{{- end }}
{{- end }}
{{- $access := $auth.access }}
{{- include "kubelynx.checkKeys" (list $access (list "enabled" "admins" "teams" "defaultNamespaces" "otherNamespaces") "auth.access") }}
{{- if not (kindIs "bool" $access.enabled) }}
{{- fail (printf "auth.access.enabled must be true or false, got %q" (toString $access.enabled)) }}
{{- end }}
{{- if $access.enabled }}
{{- if eq $auth.mode "none" }}
{{- fail "auth.access.enabled needs a sign-in mode: with auth.mode none there is no user to apply the rules to" }}
{{- end }}
{{- include "kubelynx.checkKeys" (list $access.admins (list "groups" "users") "auth.access.admins") }}
{{- range $key, $members := $access.admins }}
{{- include "kubelynx.checkStrings" (list $members (printf "auth.access.admins.%s" $key)) }}
{{- end }}
{{- include "kubelynx.checkNamespaces" (list $access.defaultNamespaces "auth.access.defaultNamespaces") }}
{{- if not (has $access.otherNamespaces (list "mask" "show")) }}
{{- fail (printf "auth.access.otherNamespaces must be mask or show, got %q" (toString $access.otherNamespaces)) }}
{{- end }}
{{- if not (kindIs "slice" $access.teams) }}
{{- fail "auth.access.teams must be a list" }}
{{- end }}
{{- $seen := list }}
{{- range $i, $team := $access.teams }}
{{- $path := printf "auth.access.teams[%d]" $i }}
{{- include "kubelynx.checkKeys" (list $team (list "name" "groups" "users" "namespaces") $path) }}
{{- include "kubelynx.checkStrings" (list (list $team.name) (printf "%s.name" $path)) }}
{{- if has $team.name $seen }}
{{- fail (printf "auth.access.teams: %q is listed twice" $team.name) }}
{{- end }}
{{- $seen = append $seen $team.name }}
{{- $groups := $team.groups | default list }}
{{- $users := $team.users | default list }}
{{- include "kubelynx.checkStrings" (list $groups (printf "%s.groups" $path)) }}
{{- include "kubelynx.checkStrings" (list $users (printf "%s.users" $path)) }}
{{- if not (or $groups $users) }}
{{- fail (printf "%s (%s) has no groups or users" $path $team.name) }}
{{- end }}
{{- if not $team.namespaces }}
{{- fail (printf "%s (%s) has no namespaces" $path $team.name) }}
{{- end }}
{{- include "kubelynx.checkNamespaces" (list $team.namespaces (printf "%s.namespaces" $path)) }}
{{- end }}
{{- end }}
{{- end }}

{{- define "kubelynx.accessRulesJSON" -}}
{{- toJson (omit .Values.auth.access "enabled") }}
{{- end }}

{{/*
Container image. image.tag defaults to the chart's appVersion, which a
release stamps to match its own image. An unreleased chart (a checkout,
appVersion 0.0.0-dev) has no image of its own: defaulting would need a
published image that doesn't exist, and any older one may not know the
flags this chart passes, so require an explicit tag instead.
*/}}
{{- define "kubelynx.image" -}}
{{- $tag := .Values.image.tag | toString -}}
{{- if and (not $tag) (eq .Chart.AppVersion "0.0.0-dev") -}}
{{- fail "this chart comes from a source checkout (appVersion 0.0.0-dev) and has no published image of its own. Set image.tag: `make deploy-kubelynx` builds and deploys the local code as kubelynx:dev; to run a release, install its chart instead: helm install kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z" -}}
{{- end -}}
{{- printf "%s:%s" .Values.image.repository ($tag | default .Chart.AppVersion) -}}
{{- end }}
