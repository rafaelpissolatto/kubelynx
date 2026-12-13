<p align="center">
  <img src="web/public/logo.svg" alt="KubeLynx logo" width="96" height="96">
</p>

<h1 align="center">KubeLynx</h1>

<p align="center">
  A lightweight Kubernetes network topology UI that turns the eBPF flow metrics Grafana Beyla exports to Prometheus into a live workload-to-workload traffic graph.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-6b3fd4"></a>
  <img alt="Go 1.26" src="https://img.shields.io/badge/go-1.26-6b3fd4">
  <img alt="React 19" src="https://img.shields.io/badge/react-19-6b3fd4">
</p>

<p align="center">
  <img src="docs/images/topology-dark.png" alt="KubeLynx topology view: workloads grouped by namespace, with live traffic edges and a flows table" width="100%">
</p>

## How it works

KubeLynx only reads telemetry that already exists. It doesn't scrape endpoints, create new metrics, or add agents or sidecars to your cluster.

```mermaid
flowchart LR
  beyla["Grafana Beyla<br/>(eBPF)"] -- network flow metrics --> prom[(Prometheus)]
  prom -- PromQL --> api["KubeLynx backend<br/>/api/*"]
  api --> ui["KubeLynx UI"]
  classDef lynx fill:#2a2342,stroke:#b79cff,color:#e6e6ef
  class beyla,prom,api,ui lynx
```

Each node in the graph is a **workload**: a Deployment, ReplicaSet, DaemonSet or StatefulSet plus its namespace, as Beyla reports it. Nodes are never Kubernetes Services, because Beyla's flow metrics carry no Service identity. [CONTEXT.md](CONTEXT.md) has the full domain vocabulary.

You run Beyla yourself. To keep its flow metrics from growing a new Prometheus series per connection, apply the collection profile in [docs/flow-cardinality.md](docs/flow-cardinality.md).

## Features

- **Live topology.** Workloads are grouped into namespace bands. Traffic shows as moving dots along edges, and inbound ports appear as badges on each workload.
- **Filters.** Pick one or more namespaces, or narrow the graph to HTTP, gRPC or TCP traffic.
- **Layout.** Choose vertical, horizontal or automatic band arrangement. Dragged positions are remembered; **Rearrange** resets them.
- **Collapse namespaces.** Collapse a namespace band into one node showing its workload count, with its edges merged per peer and metric, or **Focus** one namespace to collapse all the others. Selecting a merged edge lists the flows it stands for.
- **Flows table.** Search flows by source or destination. Selecting one shows the PromQL query behind it.
- **Refresh and theme.** Pause and resume live refresh, and switch between dark, light or system themes.
- **Bounded cardinality.** TCP ports outside a known-ports allowlist, and UDP ports other than 53, are grouped into a single `multiple` flow.

## Development

Requirements: Go 1.26, Node.js with npm, Docker, [kind](https://kind.sigs.k8s.io/), kubectl and Helm. The Docker host needs at least 8 GiB of memory (4+ CPUs recommended) and raised inotify limits. `make setup` checks both first (`make preflight`). On macOS, see [macOS / Colima](#macos--colima).

1. Spin up the dev cluster (kind, Prometheus, Grafana, Beyla, Istio in ambient mode and demo traffic):

   ```sh
   make setup
   ```

   Grafana comes with the [dotdc Kubernetes dashboards](https://github.com/dotdc/grafana-dashboards-kubernetes) (Global, Namespaces, Nodes, Pods, API server, CoreDNS) in its **Kubernetes** folder, fed by node-exporter and kube-state-metrics. They're downloaded from GitHub, pinned to a release, when Grafana starts.

   The demo runs twice. `demo-frontend` → `demo-backend` is outside the mesh, so only Beyla sees it. `mesh-frontend` → `mesh-backend` is the same pair enrolled in the Istio ambient mesh: ztunnel carries it over mTLS, and a waypoint in `mesh-backend` adds L7 metrics. Both sources (`beyla` and `istio`) therefore have traffic to show, including the per-edge mTLS status. The Istio pieces live in `dev/istio/`. Charts and Gateway API CRDs are downloaded once into `dev/.cache/`.

2. Point the backend at Prometheus, either through the HTTPS gateway (see [Local HTTPS](#local-https)) or with a port-forward to `localhost:9090`:

   ```sh
   make port-prometheus
   ```

3. Run the backend (serves the API on `:8080`):

   ```sh
   go run ./cmd/kubelynx -prometheus-url http://localhost:9090
   # or, without the port-forward, once `make trust-ca-wsl` (or `trust-ca-macos`) has run:
   go run ./cmd/kubelynx -prometheus-url https://prometheus.localhost
   ```

4. Run the frontend (proxies `/api` to the backend on `:8080`):

   ```sh
   cd web && npm install && npm run dev
   ```

Other make targets:

| Target | What it does |
| --- | --- |
| `make preflight` | Checks the Docker host's memory, CPUs and inotify limits; runs before `make cluster`. `SKIP_PREFLIGHT=1` skips it |
| `make test` | Checks that Beyla flow metrics and Istio's waypoint and ztunnel metrics (with mTLS) are reaching Prometheus, that Grafana has the dotdc dashboards and their metrics, and that the HTTPS gateway serves every route with a cert from the local CA |
| `make deploy-gateway` | Installs NGINX Gateway Fabric, the `*.localhost` Gateway (HTTPS + HTTP redirect) and the routes |
| `make certs` | Creates the local CA and the `*.localhost` server cert in `dev/gateway/certs/` (kept if already there) |
| `make trust-ca-macos` | Trusts the local CA for SSL in your macOS login keychain (Safari, Chrome, Edge, macOS curl, Go). Asks for your password |
| `make trust-ca-windows` | Trusts the local CA in your Windows user's root store (Edge, Chrome, Firefox on Windows) |
| `make trust-ca-wsl` | Trusts the local CA in WSL's system store (curl, Go, …) and, if `certutil` is installed, in Linux Chrome's NSS store. Asks for sudo |
| `make deploy-istio` | Installs the Gateway API CRDs, Istio ambient (istiod, CNI, ztunnel) and the PodMonitor that scrapes it |
| `make demo-mesh` | Deploys the meshed copy of the demo (`mesh-*` namespaces) and its waypoint |
| `make mesh-fault` | Toggles a fault for smoke tests: the `mesh-backend` Service targets a closed port, so the waypoint answers 503 and the `frontend` → `backend` edge shows 5xx errors. Run again to turn it off |
| `make istio-charts` | Pre-downloads the Istio charts and Gateway API CRDs into `dev/.cache/` |
| `make image` | Builds the `kubelynx:dev` container image |
| `make deploy-kubelynx` | Builds the image, loads it into kind and installs the Helm chart into the `kubelynx` namespace |
| `make port-kubelynx` | Port-forwards the in-cluster KubeLynx to `localhost:8080` |
| `make lint-chart` | Runs `helm lint` on the chart |
| `make port-grafana` | Port-forwards Grafana to `localhost:3000` |
| `make grafana-password` | Prints Grafana's admin password (user `admin`); anonymous visitors can only view |
| `make logs-beyla` | Tails the Beyla logs |
| `make clean` | Deletes the kind cluster |

### macOS / Colima

On macOS, kind's nodes run inside the Docker VM, and they share its kernel with everything else in the lab. Colima's defaults (2 CPUs, 2 GiB, `fs.inotify.max_user_instances = 128`) are too small for this. Without the changes below, `make setup` fails partway through:

- **Out of memory:** the API server stops answering (`TLS handshake timeout`, `http2: client connection lost`), so `kubectl wait` on the mesh waypoint times out.
- **Too few inotify instances:** one ztunnel pod crash-loops with `failed to create root cert watcher: Too many open files (os error 24)`.

Resize the VM (this keeps its disk and images), then recreate the cluster:

```sh
colima stop
colima start --cpu 6 --memory 12
make clean setup
```

Raise the inotify limits, and keep them across `colima delete`, by adding a provision step to `~/.colima/default/colima.yaml` and restarting Colima:

```yaml
provision:
  - mode: system
    script: sysctl -w fs.inotify.max_user_instances=8192 fs.inotify.max_user_watches=1048576
```

To fix a running VM right away, run `colima ssh -- sudo sysctl -w fs.inotify.max_user_instances=8192`, then delete the crash-looping ztunnel pod. On Docker Desktop, set the memory under Settings → Resources. WSL's defaults are already large enough.

### Local HTTPS

`make setup` also installs [NGINX Gateway Fabric](https://docs.nginx.com/nginx-gateway-fabric/) 2.8.0, so the lab's apps are reachable from the browser over HTTPS with no port-forward. Plain `http://` redirects to `https://`.

| URL | What |
| --- | --- |
| https://kubelynx.localhost | The in-cluster KubeLynx, once `make deploy-kubelynx` has run |
| https://prometheus.localhost | Prometheus |
| https://grafana.localhost | Grafana, with the dotdc Kubernetes dashboards (anonymous view; `make grafana-password` for admin) |
| https://demo.localhost | The plain demo backend (only Beyla sees it) |
| https://mesh.localhost | The meshed demo backend (also an edge into the mesh for the Istio source) |

`*.localhost` resolves to 127.0.0.1, so there's nothing to add to `/etc/hosts`. kind maps host ports 80 and 443 to the gateway's NodePorts (30080/30443). On WSL, Windows reaches them through WSL's localhost forwarding; on macOS, Colima and Docker Desktop forward them to the Mac.

On macOS, `*.localhost` names are resolved by the browsers and curl themselves; the system resolver only knows `localhost`. If another tool can't resolve `prometheus.localhost`, add `127.0.0.1 prometheus.localhost` (and the other names) to `/etc/hosts`. Firefox uses its own certificate store: if it rejects the cert after `make trust-ca-macos`, set `security.enterprise_roots.enabled` to `true` in `about:config` so it also reads the keychain.

The certificate comes from a local CA that `make certs` creates in `dev/gateway/certs/`. That folder is gitignored and kept across `make clean`, so you only trust the CA once. The CA is limited to `localhost` names and `127.0.0.1` (an X.509 name constraint), so trusting it can't vouch for any other site:

```sh
make trust-ca-macos     # macOS: login keychain, SSL only (asks for your password)
make trust-ca-windows   # Windows browsers (shows a confirmation dialog)
make trust-ca-wsl       # WSL: curl, Go, Python; Linux Chrome too if certutil (libnss3-tools) is installed
```

Two options cover other setups:

- **Reuse a CA you already trust**, such as the OpenObserve lab's: `make certs CA_DIR=~/local/k8s/openobserve/gateway/certs` before `make setup`. The folder must hold both `ca.crt` and `ca.key`. That CA is only read, never created or overwritten (a missing file is an error), and the server cert is still written to `dev/gateway/certs/`.
- **Run next to another lab that already holds ports 80/443**: `make clean setup GATEWAY_HTTP_PORT=8080 GATEWAY_HTTPS_PORT=8443`, then use `https://kubelynx.localhost:8443`. Pass the same ports to `make test`. kind only applies port mappings when it creates the cluster, which is why `clean` is needed.

### Backend flags

| Flag | Default | Description |
| --- | --- | --- |
| `-listen-addr` | `:8080` | Address to serve the API on |
| `-prometheus-url` | `http://localhost:9090` | Base URL of the Prometheus server to query |
| `-refresh-interval` | `15s` | How often the UI polls for fresh topology. A `?refreshInterval=<ms>` URL param overrides it per browser tab |
| `-namespace-warn-threshold` | `6` | When the namespace picker shows a non-blocking "large graphs may render slowly" warning: at this many namespaces from different prefix groups (the part before the first `-`), or "All namespaces" on a cluster with at least this many. `0` turns it off. Selections are never capped |
| `-error-warn-percent` | `1` | Error percentage (5xx, failed gRPC calls and missing responses, as a share of an edge's request rate) at or above which the UI marks an Istio HTTP/gRPC edge as a warning. Must be above `0` and at most `-error-critical-percent` |
| `-error-critical-percent` | `5` | Error percentage at or above which the UI marks an Istio HTTP/gRPC edge as critical. At most `100` |
| `-flow-series-budget` | `1000` | Logs a warning when `beyla_network_flow_bytes_total` holds more than this many series, a sign the [Beyla cardinality profile](docs/flow-cardinality.md) isn't applied. Checked at startup and every 5 minutes, independent of UI traffic; logs once when the count goes over and once when it drops back under. `0` turns it off |
| `-prometheus-bearer-token-file` | none | File containing a bearer token for Prometheus/Thanos/Mimir, sent as `Authorization: Bearer <token>`. Re-read on every request, so a rotated Secret applies without a restart. Omit for no auth. |
| `-prometheus-basic-auth-username` | none | Username for HTTP Basic auth (OpenObserve, Grafana Cloud, a Prometheus behind an auth gateway). Requires `-prometheus-basic-auth-password-file`. Can't be combined with `-prometheus-bearer-token-file` or credentials in `-prometheus-url`. |
| `-prometheus-basic-auth-password-file` | none | File containing the Basic-auth password (surrounding whitespace trimmed). Re-read on every request, so a rotated Secret applies without a restart. Requires `-prometheus-basic-auth-username`. There is deliberately no literal-password flag. |
| `-protocol-ports-file` | built-in defaults | JSON file overriding the HTTP/gRPC port classification, e.g. `{"http":["8081"],"grpc":["50052"]}` |
| `-tcp-port-allowlist-file` | built-in defaults | JSON file overriding the TCP known-ports allowlist, e.g. `{"tcp":["80","443","8080"]}` |

To query a secured Prometheus locally:

```sh
echo -n "$TOKEN" > /tmp/prom-token
go run ./cmd/kubelynx -prometheus-url https://prom.example -prometheus-bearer-token-file /tmp/prom-token
```

For a backend that uses HTTP Basic auth, such as the OpenObserve in the separate OpenObserve lab cluster (`kubectl -n monitoring port-forward svc/openobserve 5080:5080`), pass a username and a password file rather than embedding credentials in the URL:

```sh
kubectl -n monitoring get secret openobserve-credentials -o jsonpath='{.data.password}' | base64 -d > /tmp/prom-password
go run ./cmd/kubelynx -prometheus-url http://localhost:5080/api/default/prometheus \
  -prometheus-basic-auth-username root@example.com -prometheus-basic-auth-password-file /tmp/prom-password
```

The startup log's `prometheus_auth` field shows which mode is active: `none`, `bearer-file`, `basic-file`, or `url-userinfo`. Credentials embedded in `-prometheus-url` (`http://user:pass@host`) still work, but the password is redacted wherever KubeLynx logs the URL.

## Install

KubeLynx ships as a single container image: the Go backend serves the API and the embedded frontend ([ADR 0001](docs/adr/0001-single-image-packaging.md)). The Helm chart installs one Deployment and one Service. Each release publishes both to GHCR under the same version: chart `X.Y.Z` runs image `ghcr.io/rafaelpissolatto/kubelynx:X.Y.Z`. Pick a version from the [releases page](https://github.com/rafaelpissolatto/kubelynx/releases).

```sh
helm install kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z \
  -n kubelynx --create-namespace \
  --set prometheus.url=http://prometheus-operated.monitoring.svc:9090
kubectl port-forward -n kubelynx svc/kubelynx 8080:80   # then open http://localhost:8080
```

To see every setting a version supports, run `helm show values oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z`. To install from a checkout instead, point Helm at the local chart. A checkout's chart is unreleased (`appVersion` `0.0.0-dev`), so it has no image of its own and won't render until you set `image.tag`. In the dev cluster, `make deploy-kubelynx` builds the local code and sets it for you. Elsewhere, pass a published version, and make sure that image accepts every flag the checked-out chart passes:

```sh
helm install kubelynx ./charts/kubelynx -n kubelynx --create-namespace \
  --set image.tag=X.Y.Z \
  --set prometheus.url=http://prometheus-operated.monitoring.svc:9090
```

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

To tune which TCP ports keep their own edge, or which ports count as HTTP/gRPC, set them inline. The chart writes them to a ConfigMap and mounts it for the matching flag, and the pod restarts when they change. A list you set replaces the built-in one, so include every port you want:

```sh
helm upgrade kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z -n kubelynx --reuse-values \
  --set-json 'cardinality.tcpPortAllowlist={"tcp":["80","443","8080","5432"]}' \
  --set-json 'protocol.ports={"http":["80","8081"],"grpc":["50052"]}'
```

Main values:

| Value | Default | Description |
| --- | --- | --- |
| `prometheus.url` | `http://prometheus-kube-prometheus-prometheus.monitoring.svc:9090` | Prometheus base URL (required) |
| `prometheus.bearerToken.existingSecret.name` | `""` | Secret holding a bearer token; empty means no auth |
| `prometheus.bearerToken.existingSecret.key` | `token` | Key inside that Secret |
| `prometheus.basicAuth.username` | `""` | HTTP Basic-auth username; set together with `prometheus.basicAuth.existingSecret.name` |
| `prometheus.basicAuth.existingSecret.name` | `""` | Secret holding the Basic-auth password; empty means no Basic auth |
| `prometheus.basicAuth.existingSecret.key` | `password` | Key inside that Secret |
| `refreshInterval` | `15s` | How often the UI polls for fresh topology |
| `namespaceWarnThreshold` | `6` | Passed as `--namespace-warn-threshold`: how many namespaces from different prefix groups the namespace picker accepts before warning that the graph may render slowly; `0` turns it off |
| `errorWarnPercent` | `1` | Passed as `--error-warn-percent`: error percentage at or above which an Istio HTTP/gRPC edge is marked as a warning |
| `errorCriticalPercent` | `5` | Passed as `--error-critical-percent`: error percentage at or above which an Istio HTTP/gRPC edge is marked as critical |
| `flowSeriesBudget` | `1000` | Passed as `--flow-series-budget`: series count of `beyla_network_flow_bytes_total` above which KubeLynx logs a cardinality warning; `0` turns it off |
| `cardinality.tcpPortAllowlist` | `{}` | Inline `{"tcp": ["80","443"]}` rendered into a ConfigMap and passed as `--tcp-port-allowlist-file`; empty keeps the built-in allowlist. TCP ports outside it collapse into one `multiple` edge |
| `protocol.ports` | `{}` | Inline `{"http": ["80"], "grpc": ["50051"]}` rendered into a ConfigMap and passed as `--protocol-ports-file`; empty keeps the built-in HTTP/gRPC ports |

See [`values.yaml`](charts/kubelynx/values.yaml) for the rest (image, resources, security context, scheduling).

KubeLynx needs **no Kubernetes RBAC**: it only talks to Prometheus, so the chart creates no ServiceAccount, Role or ClusterRole and mounts no API token into the pod. It also has **no authentication of its own**. Before exposing it beyond the cluster network, put it behind your ingress auth or a NetworkPolicy.

To try a local build in the dev cluster, run `make setup` once, then `make deploy-kubelynx` and `make port-kubelynx`. To cut a release, see [docs/releasing.md](docs/releasing.md).

CI scans the code, dependencies, git history and image for vulnerabilities and secrets. `make scan` runs the same scanners locally. To see what runs, or to suppress a false positive, see [docs/security-scanning.md](docs/security-scanning.md).

## License

[Apache 2.0](LICENSE)
