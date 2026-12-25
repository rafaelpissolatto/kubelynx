# Telemetry sources

Each source implements the `querySource` interface in `internal/topology/source.go`:

| Method | Job |
|---|---|
| `buildQuery` | The PromQL for a namespace + protocol scope |
| `mapSample` | Turns one sample into two Workloads plus the edge data, or drops it |
| `enrichNodes` | Fills in details the metrics lack, after mapping |
| `edgeQuery` | The drill-down PromQL shown for one edge |

`BuildTopology` only calls these four methods, so adding a source never changes its control flow ([ADR 0002](../adr/0002-istio-telemetry-source.md)).

`GET /api/sources` lists only the sources that currently have data, using `count(beyla_network_flow_bytes_total)` for Beyla and `count()` over any of the three Istio metrics for Istio.

## Beyla

**Metric:** `beyla_network_flow_bytes_total` (eBPF network flows), read as `rate(...[1m])`.

| Graph field | Beyla label |
|---|---|
| Source Workload | `k8s_src_owner_name`, `k8s_src_namespace`, `k8s_src_owner_type` |
| Destination Workload | `k8s_dst_owner_name`, `k8s_dst_namespace`, `k8s_dst_owner_type` |
| Protocol / port | `transport`, `dst_port` |

- **Only one direction is counted:** `direction!="response"` drops the reverse half of each connection.
- **The protocol filter works by port**, because Beyla has no application-protocol label. HTTP is `80, 443, 3000, 5000, 8000, 8080, 8443`; gRPC is `50051, 9090` (`--protocol-ports-file` overrides both).
- **Ports are bounded.** TCP ports outside the allowlist (`--tcp-port-allowlist-file`), and UDP ports other than 53, fold into one `multiple` edge per pair. Without the [cardinality profile](../operations/beyla-cardinality.md), `dst_port` carries ephemeral ports and Prometheus grows a series per connection ([ADR 0003](../adr/0003-flow-cardinality-profile.md)).
- **An owner type of `Service`** (Beyla's capture before NAT) is treated as unknown, because a node is never a Service.
- **Not available:** mTLS status, response codes, latency.

## Istio

**Metrics:** `istio_requests_total` for HTTP/gRPC (`Metric: requests`), and `istio_tcp_sent_bytes_total + istio_tcp_received_bytes_total` for TCP (`Metric: bytes`).

| Graph field | Istio label |
|---|---|
| Source / destination Workload | `source_workload`, `source_workload_namespace`, `destination_workload`, `destination_workload_namespace` |
| Protocol | `request_protocol` (`http`, `grpc`, `tcp`) |
| `Flow.security` | `connection_security_policy` |
| `Flow.outcomes` / `errorRate` | `response_code`, `grpc_response_status` |
| Workload kind | none on these metrics, so it's looked up from kube-state-metrics ([below](#workload-kind-from-kube-state-metrics)) |
| Destination of a rejected request | `destination_service_name`, `destination_service_namespace`, resolved to Workloads via kube-state-metrics ([below](#rejected-requests-counted-through-the-service)) |

### Verified on an ambient-mode mesh

These facts were checked against a real Istio ambient mesh (ztunnel + one waypoint in front of `mesh-backend`, no sidecars) before the mapping was written:

- **Only waypoints report `istio_requests_total`** (`reporter="waypoint"`, job `istio/istio-waypoint`). Namespaces without a waypoint only produce ztunnel's L4 series (`istio_tcp_*`, job `istio/ztunnel`), so their edges are TCP-only, with no outcomes.
- **Traffic is recorded per hop.** With a waypoint, ztunnel reports `frontend → waypoint` and `waypoint → backend` as separate TCP hops. There is no direct `frontend → backend` TCP connection, so expect a waypoint node in the TCP view.
- **No destination port label** exists on any of these metrics, so Istio edges have no port.
- **`"unknown"` is Istio's placeholder** for an endpoint it couldn't resolve: traffic leaving the mesh, or a request the waypoint rejects before picking a backend (an AuthorizationPolicy deny, for example). A request the waypoint rejected still names its Service, so it is counted on the Workloads behind that Service ([below](#rejected-requests-counted-through-the-service)). Other `unknown` samples are dropped.
- **`connection_security_policy`** is `mutual_tls` on in-mesh hops and `unknown` on hops into or out of the mesh. `none` was never observed in ambient mode, but it's handled (sidecar mode, PERMISSIVE).
- **`istio_tcp_sent_bytes_total` and `istio_tcp_received_bytes_total` carry identical labels** per connection, so `+` matches them one to one.
- **Latency** for the Overview charts comes from `istio_request_duration_milliseconds` (p95, buckets in ms).

### Workload kind from kube-state-metrics

Istio names a workload after its top-level owner, so `enrichNodes` looks the kind up by `(namespace, owner_name)` in one query (3s timeout, best-effort):

```promql
max by (namespace, owner_name, owner_kind) (kube_replicaset_owner{namespace=~"<node namespaces>",owner_kind="Deployment"})
or max by (namespace, owner_name, owner_kind) (kube_pod_owner{namespace=~"<node namespaces>",owner_kind=~"StatefulSet|DaemonSet|Job"})
```

kube-state-metrics must be scraped with `honor_labels: true` (kube-prometheus-stack does this). The limits are listed in [ADR 0002's amendment](../adr/0002-istio-telemetry-source.md#amendment-workload-kind-from-kube-state-metrics-issue-132).

### Rejected requests counted through the Service

A request the waypoint rejects before picking a backend (an `AuthorizationPolicy` deny, for example) has `destination_workload="unknown"`, but `destination_service_name` and `destination_service_namespace` are still set. `resolveServices` finds the Workloads behind each such Service from kube-state-metrics: the Service's Pod endpoints (`kube_endpointslice_endpoints`, slices matched by their generated name `<service>-xxxxx`) → those pods by name, in the same namespace (`kube_pod_info`) → their top-level owner (`kube_replicaset_owner` for a Deployment). The requests are then counted on the normal `source → Workload` edge, so a denied flow shows its `4xx` outcomes instead of going quiet.

- If several Workloads back the Service, the rate is split evenly between them.
- Without kube-state-metrics, or when the Service has no endpoints, these requests are dropped as before.
- It applies to `istio_requests_total` only, not TCP, and only to names that can be Kubernetes Services. Egress hosts such as `api.example.com` are not looked up.

Details and limits: [ADR 0002's amendment](../adr/0002-istio-telemetry-source.md#amendment-service-fallback-for-unresolved-destinations-issue-130).

## Namespaces list

`GET /api/namespaces` merges the namespace label values of both sources, whichever one the UI shows. A source without data adds nothing. The queries run together, and one that fails or takes over 10 seconds fails the request.

- **Beyla:** `k8s_src_namespace` and `k8s_dst_namespace`, over everything Prometheus retains.
- **Istio:** `source_workload_namespace` and `destination_workload_namespace`, plus `destination_service_namespace` for [rejected requests](#rejected-requests-counted-through-the-service), over the last 15 minutes, so an idle minute doesn't empty the picker. `unknown` is left out.
