<p align="center">
  <img src="web/public/logo.svg" alt="KubeLynx logo" width="96" height="96">
</p>

<h1 align="center">KubeLynx</h1>

<p align="center">
  A lightweight Kubernetes network topology UI. It turns the traffic telemetry Grafana Beyla or Istio already exports to Prometheus into a live workload-to-workload graph.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-6b3fd4"></a>
  <img alt="Go 1.26" src="https://img.shields.io/badge/go-1.26-6b3fd4">
  <img alt="React 19" src="https://img.shields.io/badge/react-19-6b3fd4">
</p>

<p align="center">
  <img src="docs/images/topology-dark.png" alt="KubeLynx graph view with the Istio source: mesh-frontend and mesh-backend namespace bands, mTLS locks on edges, an erroring HTTP edge, and the flow detail with its 5xx outcome and PromQL" width="100%">
</p>

## What it is

KubeLynx draws who talks to whom in your cluster, from telemetry you already have. It doesn't scrape endpoints, create metrics, or add agents or sidecars. It needs no Kubernetes RBAC: it only reads Prometheus.

Every node is a **workload** (a Deployment, StatefulSet, DaemonSet… plus its namespace), never a Service. Pick the source per view:

- **Beyla**: eBPF network flows, bytes per second and ports, for any workload.
- **Istio**: mesh telemetry, with request rates, mTLS status and error rates per edge.

## Features

- **Live graph.** Workloads grouped into namespace bands, with animated traffic edges and inbound ports.
- **Beyla or Istio**, switchable from the toolbar. With Istio, edges show **mTLS status** and **error rates and response outcomes**.
- **Issues summary** of erroring and plaintext flows, plus a *show only problems* view.
- **Focus mode** on a workload, with caller and dependency depth (1 hop, 2 hops, all).
- **Overview tab** with cluster-wide stats and traffic charts (rates, p95 latency with Istio).
- **Shareable links**: the URL holds the namespaces, filters, selection and focus.
- **Collapse or focus namespaces**, and filter by namespace and by HTTP, gRPC or TCP.
- **Flows table** with search. Each flow shows the PromQL behind it.
- **Layouts you can keep:** vertical, horizontal or auto band arrangement; dragged positions are remembered.
- **Bounded cardinality:** ephemeral ports fold into a single `multiple` edge.

## How it works

```mermaid
flowchart LR
  src["Grafana Beyla (eBPF)<br/>or Istio"] -- traffic metrics --> prom[(Prometheus)]
  prom -- PromQL --> api["KubeLynx backend<br/>/api/*"]
  api --> ui["KubeLynx UI"]
  classDef lynx fill:#2a2342,stroke:#b79cff,color:#e6e6ef
  class src,prom,api,ui lynx
```

One Go binary serves the API and the embedded UI, and queries Prometheus on each refresh. See the [architecture docs](docs/architecture/README.md).

## Quick start

KubeLynx needs a Prometheus that holds Beyla's or Istio's traffic metrics. Start from what you have:

| You have | Do this |
| --- | --- |
| Nothing yet | [Install Prometheus, Beyla and KubeLynx](docs/install.md#start-from-nothing) |
| Prometheus, but no traffic metrics | [Add Beyla, then KubeLynx](docs/install.md#prometheus-only) |
| Prometheus and Beyla | [Check Beyla's labels and cardinality, then install KubeLynx](docs/install.md#prometheus-and-beyla) |
| Prometheus and Istio | [Check Istio's metrics, then install KubeLynx](docs/install.md#prometheus-and-istio) |
| Thanos, Mimir, OpenObserve or Grafana Cloud | [Point KubeLynx at its API, with a token or Basic auth](docs/install.md#a-hosted-or-remote-prometheus-api) |

Then check that [it's working](docs/install.md#is-it-working).

KubeLynx has **no sign-in by default**. Keep it behind a port-forward, or put it behind your ingress auth before exposing it. It can also sign users in with your identity provider or take them from a login proxy, and [limit each team to its namespaces](docs/install.md#sign-in-and-team-access). For port tuning and every chart value, see [docs/install.md](docs/install.md).

## Try it locally

The repo includes a kind lab with Prometheus, Grafana, Beyla, Istio ambient and demo traffic:

```sh
make setup             # kind cluster + everything KubeLynx reads (needs Docker with 8 GiB+)
make deploy-kubelynx   # build and install the local code
make port-kubelynx     # http://localhost:8080
```

See [docs/contributing/development.md](docs/contributing/development.md) to run the backend and UI from source, and for macOS/Colima notes.

## Documentation

| | |
|---|---|
| [Install](docs/install.md) · [Configuration](docs/configuration.md) · [Chart values](charts/kubelynx/README.md) | Running KubeLynx |
| [Beyla cardinality](docs/operations/beyla-cardinality.md) · [Troubleshooting](docs/operations/troubleshooting.md) | Operating it |
| [Architecture](docs/architecture/README.md) · [API](docs/architecture/api.md) · [ADRs](docs/adr/) · [Glossary](CONTEXT.md) | How it works |
| [Development](docs/contributing/development.md) · [Releasing](docs/contributing/releasing.md) · [Security scanning](docs/contributing/security-scanning.md) | Contributing |

Everything is indexed in [docs/README.md](docs/README.md).

## License

[Apache 2.0](LICENSE)
