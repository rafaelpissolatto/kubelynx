# Development

The dev lab is a local kind cluster with everything KubeLynx reads: Prometheus (kube-prometheus-stack), Grafana, Beyla, Istio in ambient mode, demo traffic and an HTTPS gateway.

## Requirements

Requirements: Go 1.26, Node.js with npm, Docker, [kind](https://kind.sigs.k8s.io/), kubectl and Helm. The Docker host needs at least 8 GiB of memory (4+ CPUs recommended) and raised inotify limits. `make setup` checks both first (`make preflight`). On macOS, see [macOS / Colima](#macos--colima).

## Run it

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

4. Run the frontend (proxies `/api` and `/auth` to the backend on `:8080`):

   ```sh
   cd web && npm install && npm run dev
   ```

To work on the UI without a cluster or backend, run `cd web && npm run dev:fixtures` instead of steps 1–4. It answers `/api` from canned scenarios: open `http://localhost:5173/?fixture=istio-problems`, for example. The scenarios are listed in [web/README.md](../../web/README.md#fixture-mode).

## Make targets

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
| `make deploy-login-proxy` | After `make deploy-kubelynx`: puts Dex and oauth2-proxy in front of it, with sign-in and access rules on (`dev/login-proxy/`). `kubelynx.localhost` stops working meanwhile, since only oauth2-proxy may connect |
| `make port-login-proxy` | Port-forwards both, for signing in at `http://localhost:4180` as `admin@`, `backend@` or `nobody@example.com` (password `password`) |
| `make test-login-proxy` | Fails if any other pod can reach KubeLynx |
| `make remove-login-proxy` | Removes it, and turns sign-in off again |
| `make deploy-oidc` | After `make deploy-kubelynx`: adds Dex and turns on KubeLynx's own sign-in, with the same users and access rules (`dev/oidc/`). Use it or the login proxy, not both |
| `make port-oidc` | Port-forwards both, for signing in at `http://localhost:8080`. The browser must take `dex.localhost` to this machine, as Chrome and Firefox do; for others, add it to `/etc/hosts` |
| `make remove-oidc` | Removes it, and turns sign-in off again |
| `make lint-chart` | Runs `helm lint` on the chart, plus the chart checks in `dev/scripts/check-chart.sh` |
| `make chart-docs` | Regenerates the chart's values reference (`charts/kubelynx/README.md`) with helm-docs |
| `make check-chart-docs` | Fails if that reference is out of date (run in CI) |
| `make port-grafana` | Port-forwards Grafana to `localhost:3000` |
| `make grafana-password` | Prints Grafana's admin password (user `admin`); anonymous visitors can only view |
| `make logs-beyla` | Tails the Beyla logs |
| `make clean` | Deletes the kind cluster |

## macOS / Colima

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

## Local HTTPS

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

## Smoke-testing the error display

`make mesh-fault` turns a backend fault on and off. While it's on, the `mesh-backend` Service targets a closed port, so the waypoint answers `503` and the `frontend` → `backend` edge shows as erroring with the Istio source. Run it again (or `make demo-mesh`) to restore it. It takes a few seconds to reach the waypoint each way.

## Docs

- **Chart values:** edit the `# --` comments in `charts/kubelynx/values.yaml`, then run `make chart-docs`. CI fails if the generated `charts/kubelynx/README.md` is stale.
- **Decisions** go in [`docs/adr/`](../adr/). Work in progress can have a plan in [`plan/`](../../plan/README.md), which is deleted when the work merges.
- [Releasing](releasing.md) and [security scanning](security-scanning.md) have their own pages.

