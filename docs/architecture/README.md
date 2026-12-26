# Architecture

KubeLynx is a single Go binary that turns telemetry already in Prometheus into a workload-to-workload traffic graph. It doesn't scrape anything, add agents or sidecars, or talk to the Kubernetes API.

```mermaid
flowchart LR
  subgraph cluster["Your cluster"]
    beyla["Grafana Beyla<br/>(eBPF network flows)"]
    istio["Istio<br/>(ztunnel / waypoint)"]
    ksm["kube-state-metrics<br/>(optional)"]
  end
  beyla -- beyla_network_flow_bytes_total --> prom[(Prometheus)]
  istio -- "istio_requests_total<br/>istio_tcp_*_bytes_total" --> prom
  ksm -- "kube_*_owner<br/>(Istio workload kinds)" --> prom
  prom -- PromQL --> api["KubeLynx backend<br/>/api/*"]
  api -- JSON --> ui["KubeLynx UI<br/>(embedded React app)"]
  classDef lynx fill:#2a2342,stroke:#b79cff,color:#e6e6ef
  class beyla,istio,ksm,prom,api,ui lynx
```

## Components

| Component | Where | What it does |
|---|---|---|
| Backend | `cmd/kubelynx`, `internal/api` | HTTP server: the JSON API ([api.md](api.md)), the embedded UI, `/healthz`. Validates flags at startup. |
| Topology | `internal/topology` | Builds PromQL for the selected source, maps samples to the [topology model](topology-model.md), and runs the background cardinality check. |
| Prometheus client | `internal/promclient` | Shared `promv1.API`, with optional file-based credentials ([security.md](security.md)). |
| UI | `web/` | React 19 + `@xyflow/react`, built by Vite and embedded with the `embedui` build tag ([frontend.md](frontend.md)). |
| Chart | `charts/kubelynx` | One Deployment and one Service ([install guide](../install.md)). |

## Telemetry sources

KubeLynx can read either of two sources, chosen per request with `?source=`. Both are mapped to the same `Graph` shape, and nodes are always Workloads. [telemetry-sources.md](telemetry-sources.md) covers what each source can show and how its labels are mapped.

| | Beyla | Istio |
|---|---|---|
| Metrics | `beyla_network_flow_bytes_total` | `istio_requests_total`, `istio_tcp_sent/received_bytes_total` |
| Rate unit | bytes/s | requests/s (HTTP/gRPC), bytes/s (TCP) |
| Ports | yes (`dst_port`) | no |
| mTLS status | no | yes |
| Errors / outcomes | no | yes (HTTP/gRPC) |
| Workload kind | from the metric | from kube-state-metrics, if present |

## Request lifecycle

The UI polls `/api/topology` every refresh interval (15s by default) while the Graph tab is visible:

```text
GET /api/topology?namespace=a,b&protocol=all&source=istio
  validate protocol, source                       → 400 if invalid
  topology.BuildTopology
    querySource.buildQuery → one instant query   → 502 if Prometheus fails
    for each sample: mapSample → Workloads + edge key
    sum samples per edge (source, target, protocol, port)
    querySource.enrichNodes                       # Istio: kinds from kube-state-metrics, 3s cap, best-effort
    per edge: rate, security rollup, outcomes, drill-down PromQL
  → Graph JSON
```

Each request is computed fresh from Prometheus, and the backend keeps no state between requests. The only background work is the Beyla series-budget check (`--flow-series-budget`), every 5 minutes.

## Deployment

The image and chart are built and released as described in [ADR 0001](../adr/0001-single-image-packaging.md) and [ADR 0006](../adr/0006-release-pipeline.md):

- **One image:** a distroless, non-root image serves both the API and the UI.
- **Runs as one replica, served at `/`:** no sub-path support, no HPA or PodDisruptionBudget.
- **Locked down:** no Kubernetes RBAC, no ServiceAccount token, read-only root filesystem.
- **Runtime config:** settings the UI needs reach it through `/api/config` ([ADR 0004](../adr/0004-runtime-config-endpoint.md)).

## Decisions

| ADR | Decision |
|---|---|
| [0001](../adr/0001-single-image-packaging.md) | One image; the backend embeds the frontend |
| [0002](../adr/0002-istio-telemetry-source.md) | Selectable Beyla/Istio source, one Graph shape, Workload-only nodes (amendments: mTLS, outcomes, kinds) |
| [0003](../adr/0003-flow-cardinality-profile.md) | Bound Beyla cardinality at collection time, not inside KubeLynx |
| [0004](../adr/0004-runtime-config-endpoint.md) | Runtime settings reach the UI through `/api/config` |
| [0005](../adr/0005-prometheus-credentials-from-files.md) | Prometheus credentials from files, re-read per request |
| [0006](../adr/0006-release-pipeline.md) | Image + OCI chart on GHCR, lockstep versions, tags from commit messages |
| [0007](../adr/0007-optional-sign-in-and-namespace-access.md) | Optional sign-in and per-Team namespace access, both off by default (not built yet) |
