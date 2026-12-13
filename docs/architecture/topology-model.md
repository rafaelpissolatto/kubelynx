# Topology model

The words used here (Workload, Flow, Service) are defined in [CONTEXT.md](../../CONTEXT.md). This page describes the JSON shape and how it's computed (`internal/topology/graph.go`, `topology.go`).

```text
Graph
├── nodes: []Workload   { id: "ns/name", name, namespace, ownerKind? }
└── edges: []Flow       { source, target, protocol?, port?, rate, metric, query,
                          security?, mtlsRatio?, errorRate?, outcomes? }
```

## Workload (node)

A node is a Kubernetes owner object (Deployment, StatefulSet, DaemonSet, Job…) plus its namespace. Its ID is `namespace/name`. **It is never a Service**, even with Istio, which does report Service identity ([ADR 0002](../adr/0002-istio-telemetry-source.md)).

`ownerKind` is optional. Beyla reports it per sample when the label is present; its `Service` owner type (a pre-NAT capture) is treated as unknown. For Istio it's looked up in kube-state-metrics ([telemetry-sources.md](telemetry-sources.md#workload-kind-from-kube-state-metrics)). When two samples disagree, a non-empty kind wins over an empty one.

## Flow (edge)

**Aggregation.** One source can report the same logical connection many times: Beyla once per node and both before and after NAT, Istio once per reporter. Samples are summed into one edge per key:

```text
edgeKey = (source workload, target workload, protocol, bounded port)
```

**Fields:**

| Field | Meaning |
|---|---|
| `rate` | Per-second rate over a 1m window, in the unit given by `metric` |
| `metric` | `bytes` (Beyla, Istio TCP) or `requests` (Istio HTTP/gRPC). The UI formats by it and never compares the two units. |
| `port` | Beyla only. Ports outside the allowlist become `multiple`. |
| `query` | The drill-down PromQL for exactly this edge, shown in the flow detail |
| `security` | Istio only: `mutual_tls`, `none`, `mixed` or `unknown` (see below) |
| `mtlsRatio` | Set only when `security` is `mixed`: the mTLS share of the rate |
| `outcomes` | Istio HTTP/gRPC only: rate per class `1xx`…`5xx`, `grpc_error`, `no_response` |
| `errorRate` | Sum of `5xx` + `grpc_error` + `no_response`. Absent (not 0) when the source can't observe outcomes. |

### Security rollup

Each sample's `connection_security_policy` rate is summed per edge:

- only `mutual_tls` > 0 → `mutual_tls`
- only `none` > 0 → `none`
- both > 0 → `mixed`, and `mtlsRatio = mutual_tls / (mutual_tls + none)`
- neither → `unknown`

A Beyla edge has no `security` field at all.

### Outcome classes

Each request sample gets one class:

- `grpc_error`: `grpc_response_status` is set and not `0`
- otherwise `no_response`: `response_code` is `0`
- otherwise the HTTP class of `response_code`

**4xx is not an error:** 404s and 401s are often expected. The UI's warning and critical thresholds are percentages of the rate, set by `--error-warn-percent` (default 1) and `--error-critical-percent` (default 5).

## Namespace scoping

`?namespace=a,b` keeps every edge where **either end** is in `a` or `b`, so a namespace's callers and dependencies outside the selection still appear. `all` applies no namespace filter. Namespace names are regex-escaped before they go into PromQL.

## Protocol filter

| Value | Beyla | Istio |
|---|---|---|
| `all` | everything | `istio_requests_total` + TCP bytes |
| `http` / `grpc` | by destination port (configurable) | `request_protocol="http"` / `"grpc"` |
| `tcp` | TCP outside the HTTP/gRPC ports | TCP byte metrics only |
