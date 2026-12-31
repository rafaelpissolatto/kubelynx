# A selectable telemetry source (Beyla or Istio), same Graph shape, Workload-only identity

Status: accepted. Its Workload-only node identity is superseded for the Istio source by [ADR 0009](0009-service-nodes.md).

KubeLynx gets a second data source: Istio's mesh telemetry (`istio_requests_total` for HTTP/gRPC, `istio_tcp_sent_bytes_total`/`istio_tcp_received_bytes_total` for raw TCP), selectable from the UI like Kiali's metric-source picker, alongside the existing Beyla source. We considered three designs and picked the first.

1. **One `Graph`/`Workload`/`Flow` shape, a `source` selector, source-specific query builders.** `BuildTopology` is generalized to take a `source` parameter (`beyla` | `istio`); each source has its own PromQL and label mapping but produces the identical `Graph` JSON shape. `/api/topology` gains `?source=`, and a new `/api/sources` (mirroring `/api/namespaces` and `/api/protocols`) reports which sources are actually observed in Prometheus, so the UI only offers a toggle when there's a real second source to switch to. **Chosen** — keeps the frontend source-agnostic (no `if (source === 'istio')` branching in rendering code) and reuses every existing seam (swimlanes, filters, flow table, PromQL-behind-the-edge panel).
2. **Separate endpoint per source (`/api/topology/istio`).** Rejected — doubles the API surface for no benefit, and would need its own namespace/protocol-filter wiring duplicated.
3. **Merge both sources into one combined graph.** Rejected — Beyla and Istio observe overlapping but differently-shaped traffic (mesh-only vs. all network traffic); silently merging them risks double-counting or misleading combined edges. A side-by-side comparison view is a future enhancement, not v1.

Two consequences of option 1:

- **`Flow` generalizes its rate field.** Beyla's edges are always a byte rate. Istio's HTTP/gRPC edges (`istio_requests_total`) are a *request* rate, not bytes — there is no standard byte-rate metric for HTTP traffic in Istio's default telemetry. `Flow.BytesPerSecond` becomes `Flow.Rate` (`float64`) plus `Flow.Metric` (`"bytes"` | `"requests"`), so the frontend's edge-thickness scaling and labels key off `Metric` instead of assuming bytes. Istio's TCP edges keep `Metric: "bytes"` (`istio_tcp_sent_bytes_total` + `istio_tcp_received_bytes_total`, matching Beyla's shape).
- **Node identity stays Workload-only for both sources, even though Istio also reports real Service identity** (`destination_service_name`). Per `CONTEXT.md`, a graph node is always a Workload. The Istio source builds nodes from `source_workload`/`source_workload_namespace` → `destination_workload`/`destination_workload_namespace`, discarding `destination_service_name` for node identity — the same Workload shape Beyla produces, from a different label set. Rendering Services as a distinct node kind (which Istio, unlike Beyla, could actually support) is deferred: it's a bigger change to `CONTEXT.md`'s vocabulary and the graph model than "add a second source," and isn't needed to ship the source switch. Superseded by ADR 0009 when `services=true`.

Exact label names on `istio_requests_total`/`istio_tcp_*` (e.g. how a destination port surfaces, if at all, in default Istio standard metrics) are confirmed against a real `istioctl install --set profile=demo` mesh during implementation, not assumed here.

## Amendment: per-Flow mTLS status (issue #90)

Istio's metrics carry `connection_security_policy`, which KubeLynx used to drop when summing samples into a `Flow`. Issue #90 keeps it through aggregation and adds two **optional** fields to `Flow`. This is an additive, backward-compatible change to the shared `/api/topology` contract: existing fields are untouched, and a client that ignores the new fields sees the same graph as before.

```go
// Flow (internal/topology/graph.go), new fields only
Security  string  `json:"security,omitempty"`  // "mutual_tls" | "none" | "mixed" | "unknown"; omitted for Beyla
MTLSRatio float64 `json:"mtlsRatio,omitempty"` // share of Rate that was mutual_tls, (0,1); only set when Security == "mixed"
```

`BuildTopology` sums each edge's rate per policy (per `edgeKey`, the same grouping as `Rate`) and derives one value per edge:

| Per-policy rate on the edge | `security` | `mtlsRatio` |
| --- | --- | --- |
| only `mutual_tls` > 0 | `mutual_tls` | omitted |
| only `none` > 0 | `none` | omitted |
| `mutual_tls` > 0 and `none` > 0 | `mixed` | `mutual_tls / (mutual_tls + none)` |
| neither (label missing, `unknown`, or zero rate) | `unknown` | omitted |

Samples labelled `unknown` (or missing the label) don't count toward either side, so an edge with `mutual_tls` traffic plus some unlabelled traffic is still `mutual_tls`. The `querySource` seam returns the sample's policy from `mapSample`; Beyla returns `""` and its Flows never set `security`, so the frontend shows nothing for Beyla rather than a misleading "unknown".

Observed on the ambient lab mesh (ztunnel + one waypoint): the waypoint's `istio_requests_total` and ztunnel's in-mesh `istio_tcp_*` hops report `mutual_tls`, and every hop into or out of the mesh reports `unknown`. `none` never appeared, because in ambient mode a plaintext hop to a non-mesh workload is reported as `unknown`. On such a mesh the UI shows those edges as unknown, not plaintext; `none` still renders as plaintext wherever Istio reports it.

Example (`source=istio`):

```json
{"source":"mesh-frontend/frontend","target":"mesh-backend/backend","protocol":"tcp","rate":5120,"metric":"bytes","query":"…","security":"mutual_tls"}
{"source":"mesh-backend/backend","target":"mesh-backend/db","protocol":"http","rate":12.5,"metric":"requests","query":"…","security":"mixed","mtlsRatio":0.8}
```

Example (`source=beyla`), unchanged: `{"source":"demo/frontend","target":"demo/api","protocol":"TCP","port":"8080","rate":1200,"metric":"bytes","query":"…"}`

## Amendment: per-Flow error rate and response outcomes (issue #91)

`istio_requests_total` carries `response_code`, `grpc_response_status` and `response_flags`, which KubeLynx used to drop when summing samples into a `Flow`. Issue #91 keeps the first two through aggregation as two more **optional** `Flow` fields, additive and backward compatible like the mTLS ones:

```go
// Flow (internal/topology/graph.go), new fields only
ErrorRate *float64           `json:"errorRate,omitempty"` // errors/s; 0 on a healthy L7 edge, omitted when there are no outcomes
Outcomes  map[string]float64 `json:"outcomes,omitempty"`  // rate per class: "1xx".."5xx", "grpc_error", "no_response"
```

Each request sample gets one class (`outcomeClass` in `internal/topology/istio.go`): `grpc_error` if `grpc_response_status` is set and not `0`, else `no_response` if `response_code` is `0`, else the `response_code`'s class. Without `grpc_response_status`, gRPC falls back to the HTTP code, which under-counts failures because gRPC reports errors in trailers on an HTTP 200. Errors are `5xx`, `grpc_error` and `no_response`; 4xx is not, because 404/401 are often expected. Classes, not raw codes, keep the payload small.

- `ErrorRate` is a pointer so "healthy" (`0`) and "not observable" (absent) stay distinct: TCP edges (`istio_tcp_*`, which have no response code) and every Beyla edge omit both fields, and the UI shows "n/a" there, never 0 %.
- The error ratio (`errorRate / rate`) is computed in the UI only; the server sends rates.
- The UI's warning and critical thresholds are percentages served by `/api/config` (`errorWarnPercent`, `errorCriticalPercent`; flags `--error-warn-percent` / `--error-critical-percent`, Helm `errorWarnPercent` / `errorCriticalPercent`; default 1 and 5).
- `response_flags` (retries, upstream failures, circuit breaking) is not read yet; it is the issue's stretch goal.

Observed on the ambient lab mesh: only the waypoint reports `istio_requests_total` (`response_code="200"`, `response_flags="-"`, no `grpc_response_status` label, since the demo has no gRPC traffic). Traffic that only ztunnel handles produces `istio_tcp_*` series alone, with `response_flags` but no response code, so those edges have no outcomes.

Example (`source=istio`):

```json
{"source":"mesh-frontend/frontend","target":"mesh-backend/backend","protocol":"http","rate":10,"metric":"requests","query":"…","security":"mutual_tls","errorRate":0.5,"outcomes":{"2xx":9.5,"5xx":0.5}}
{"source":"mesh-frontend/frontend","target":"mesh-backend/backend","protocol":"tcp","rate":5120,"metric":"bytes","query":"…","security":"mutual_tls"}
```

## Amendment: Workload kind from kube-state-metrics (issue #132)

Istio's metrics have no owner-kind label, so Istio nodes used to have an empty `OwnerKind` (the panel showed `Kind: —`). The `querySource` seam gets a fourth method, `enrichNodes(ctx, api, nodes)`, which `BuildTopology` calls once after mapping every sample. It is best-effort and never fails the topology. Beyla's is a no-op, because Beyla reports `k8s_*_owner_type` itself. Istio's (`fillOwnerKinds` in `internal/topology/ownerkind.go`) reads kube-state-metrics, already in most Prometheus setups, so KubeLynx still needs nothing but Prometheus:

```promql
max by (namespace, owner_name, owner_kind) (kube_replicaset_owner{namespace=~"<node namespaces>",owner_kind="Deployment"})
or max by (namespace, owner_name, owner_kind) (kube_pod_owner{namespace=~"<node namespaces>",owner_kind=~"StatefulSet|DaemonSet|Job"})
```

Istio's `*_workload` is the top-level owner's name, so a node matches on `(namespace, owner_name)`. The pod label isn't used, because on `kube_replicaset_owner` it names the kube-state-metrics pod.

- **Namespaces:** the lookup covers every node's namespace, including peers outside the requested filter.
- **Cost:** one extra instant query per Istio topology request, so one per UI poll (15s by default). It is not cached.
- **Timeout:** the lookup has its own 3s timeout, so a slow query can't hold up `/api/topology`.
- **Failures:** with no kube-state-metrics series, a failed or timed-out query (logged as a warning), or a non-vector result, kinds stay empty and the graph is still served.
- **`honor_labels` is required:** kube-state-metrics must be scraped with `honor_labels: true` (kube-prometheus-stack does this). Otherwise `namespace` holds kube-state-metrics' own namespace, the real one moves to `exported_namespace`, and nothing matches. That case logs at debug level only.
- **Ambiguous names:** if two owner kinds share a name in one namespace, the kind is left empty rather than guessed. This also happens for up to 5 minutes after a workload changes kind under the same name (for example Deployment → StatefulSet), while the old series is still within Prometheus' staleness window.
- **Not resolved:** bare Pods, ReplicaSets without a Deployment, Argo Rollouts, and CronJob-created Jobs (Istio names those after the CronJob).

## Amendment: Service fallback for unresolved destinations (issue #130)

When a waypoint rejects a request before picking a backend pod (an `AuthorizationPolicy` deny, for example), `istio_requests_total` reports `destination_workload="unknown"` but still names the Service (`destination_service_name`, `destination_service_namespace`). These samples used to be dropped, so a denied flow looked idle. Now the Istio source counts them on the Workloads behind that Service. Nodes stay Workloads: the Service is only used to find one. With `services=true` these requests end at the Service instead, and this lookup isn't used (ADR 0009).

The `querySource` seam gets a fifth method, `resolveServices(ctx, api, services)`. `mapSample` marks such a sample with its Service instead of a destination Workload, and `BuildTopology` resolves every marked Service in one call before counting those samples. Beyla's is a no-op. Istio's (`resolveServiceWorkloads` in `internal/topology/servicefallback.go`) reads kube-state-metrics in one query:

```promql
max by (namespace, endpointslice, targetref_name) (<slices>)
or max by (namespace, pod, created_by_kind, created_by_name) (
  kube_pod_info{namespace=~"<Service namespaces>",created_by_kind=~"ReplicaSet|StatefulSet|DaemonSet"}
  * on (namespace, pod) group_left ()
  max by (namespace, pod) (label_replace(<slices>, "pod", "$1", "targetref_name", "(.+)")))
or max by (namespace, replicaset, owner_name) (kube_replicaset_owner{namespace=~"<Service namespaces>",owner_kind="Deployment"})

# <slices> = kube_endpointslice_endpoints{namespace=~"<Service namespaces>",endpointslice=~"(<Service names>)-[a-z0-9]{5}",targetref_kind="Pod"}
```

The three series sets are joined in Go. kube-state-metrics exports no link from an EndpointSlice to its Service (the `kubernetes.io/service-name` label needs a labels allowlist), so a slice is matched by the name the EndpointSlice controller generates for it: `<service>-` plus 5 random characters. A Service's Pod endpoints are then matched to pods by name (`targetref_name`), **in the Service's namespace**. Pods are matched by name, not IP, because a finished pod keeps its `pod_ip` in `kube_pod_info` and the CNI can hand that IP to a live pod. `kube_pod_info` is joined to the slices in PromQL, so only the Services' own pods are read. Each pod is mapped to its top-level owner, named the way Istio names `destination_workload`, so rejected and served requests land on the same edge. A ReplicaSet's owner is its Deployment; a StatefulSet or DaemonSet owns the pod directly.

- **Which samples:** only `istio_requests_total` with an unresolved `destination_workload`, a resolved source Workload, and a `destination_service_name` that can be a Kubernetes Service (a DNS-1035 label: at most 63 characters, no dots). Egress to a ServiceEntry host such as `api.example.com` also reports `destination_workload="unknown"`, but no EndpointSlice is named after a hostname, so it is never looked up. A sample with neither a destination Workload nor a Service is still dropped, and so is one with a Workload name but an `unknown` namespace. TCP is unchanged: a ztunnel L4 deny carries no bytes, and already names its Workload.
- **Namespace filter:** with a filter, the request query gains a third `or` branch matching `destination_workload=~"|unknown"` and `destination_service_namespace` against the filter. Otherwise requests rejected *into* a filtered namespace would never be fetched, since their destination namespace is `unknown`.
- **Even split:** if several Workloads back the Service (a canary, or blue/green), each gets an equal share of the sample's rate, outcomes and security. Which backend a rejected request was meant for isn't observed, so the split is an assumption, not a measurement. Endpoint readiness is ignored: a denied request never reached a pod.
- **Drill-down:** an edge that counts rejected requests gets one more `or` term per Service in its PromQL, matching `destination_workload=~"|unknown"` and the Service. For a split Service, that term returns the Service's whole rejected rate, not the edge's share.
- **Cost:** one extra instant query, sent only when the result contains such samples, so on every poll while a deny is active. Slices and pods are read only for the named Services. The ReplicaSet part is scoped by namespace only, so it returns every ReplicaSet in those namespaces, including the old ones a Deployment keeps (10 by default). It is not cached (see `docs/tech-debt.md`).
- **Timeout:** 3s, its own, like the Workload-kind lookup. The two lookups run one after the other, so in the worst case `/api/topology` waits up to 6s longer than the flow query alone.
- **Failures:** with no kube-state-metrics series, a failed or timed-out query (a warning), a non-vector result, or a Service with no endpoints (for example scaled to 0), those samples are dropped as before and the graph is still served. No match at all logs at debug level.
- **`honor_labels` is required,** as for the Workload-kind lookup.
- **Not resolved:** endpoints that aren't Pods, bare Pods, ReplicaSets without a Deployment, and Jobs. Istio names a CronJob's pods after the CronJob, not the Job, so a Job can't be named the way Istio would; Jobs behind a Service are rare. A pod that shows two owners (recreated under the same name within Prometheus' staleness window) is skipped rather than guessed.
- **Errors:** a policy-deny `403` stays a `4xx` outcome, which isn't an error (#136 decides whether it should be).
- **EndpointSlices, not Endpoints:** checked on the lab, where kube-prometheus-stack runs kube-state-metrics v2.21 with the `endpointslices` collector and without `endpoints`, so `kube_endpoint_address` doesn't exist there. The Endpoints API is also deprecated.
- **Slice names:** a Service whose name is too long for the generated prefix (over about 57 characters), and slices not made by the EndpointSlice controller, aren't matched.
