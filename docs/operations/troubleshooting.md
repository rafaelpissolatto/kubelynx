# Troubleshooting

## What the UI shows

| Message | What it means | Fix |
| --- | --- | --- |
| **Prometheus unreachable.** failed to query prometheus | The backend can't query Prometheus | [Prometheus unreachable](#prometheus-unreachable) |
| **No traffic data found.** Prometheus has no `beyla_network_flow_bytes_total` series at all… | Prometheus answers, but has no Beyla flows. You also see this on an Istio-only cluster | With Istio, open `/?source=istio&namespace=all`. With Beyla, check that [Prometheus scrapes it](../install.md#is-it-working) |
| No workload traffic observed in "default" yet. | There's data, but not for this namespace, source and protocol | Choose **All namespaces** and the **All** protocol, then see [No traffic in a busy namespace](#no-traffic-in-a-busy-namespace) |
| No namespaces observed yet. (namespace picker) | No Beyla metrics. Normal with Istio only | Choose **All namespaces** |
| Couldn't load the cluster overview. | The same failure as "Prometheus unreachable", on the Overview tab | [Prometheus unreachable](#prometheus-unreachable) |
| No flows observed cluster-wide right now. | No flows for this source in the last minute | [Is it working?](../install.md#is-it-working) |
| Couldn't load traffic history. / No traffic history for this source. | The charts' range query failed, or returned nothing | If the graph works, wait a few minutes for history to build up. Otherwise, as for the graph |
| Refresh failing · showing data from 14:05 | It worked before, and the latest refresh failed | [Prometheus unreachable](#prometheus-unreachable) |
| invalid source "x" (valid: beyla, istio) / invalid protocol "x" (valid: all, http, grpc, tcp) | A mistyped `?source=` or `?protocol=` in the URL | Correct the URL |

## Prometheus unreachable

The backend got an error from Prometheus and answered `502`. Its log has the reason (`kubectl logs -n kubelynx deploy/kubelynx`). The usual causes:
- a wrong `prometheus.url`
- a NetworkPolicy blocking egress
- a `401`/`403` because the bearer token or Basic-auth Secret is missing or wrong

The startup log's `prometheus_auth` field shows which auth mode is active.

## No traffic in a busy namespace

- **Check the source:** `GET /api/sources` lists only the sources that have data. Beyla needs `beyla_network_flow_bytes_total`; Istio needs `istio_requests_total` or `istio_tcp_*`.
- **Check the namespace:** with Istio, only namespaces enrolled in the mesh produce series.
- **Run the edge's PromQL yourself:** select any flow to see it, and run it in Prometheus.

## Other symptoms

**The namespace picker is empty with the Istio source.**
The picker lists namespaces from Beyla's metrics only. Choose **All namespaces**.

**Istio workloads show `Kind: —`.**
The kind comes from kube-state-metrics ([how](../architecture/telemetry-sources.md#workload-kind-from-kube-state-metrics)). Check that `kube_replicaset_owner` and `kube_pod_owner` exist in Prometheus, and that kube-state-metrics is scraped with `honor_labels: true`. Without it, the real namespace ends up in `exported_namespace` and nothing matches. Bare Pods, Argo Rollouts and CronJob Jobs never get a kind.

**With Istio, a waypoint node sits between two workloads in the TCP view.**
That's expected. ztunnel reports each hop (`frontend → waypoint`, `waypoint → backend`) separately. The HTTP/gRPC edge from the waypoint's metrics goes directly from `frontend` to `backend`.

**Requests denied by an AuthorizationPolicy don't show as errors.**
The waypoint rejects them before picking a backend, so Istio records the destination Workload as `unknown`. KubeLynx counts them on the Workloads behind the destination Service, so the edge stays and shows the `403`s under its outcomes. 4xx responses never count as errors, though (#136 asks whether policy denies should).

If the edge still goes quiet, KubeLynx couldn't find the Service's Workloads. Check that kube-state-metrics is scraped with `honor_labels: true` and exports `kube_endpointslice_endpoints` (the `endpointslices` collector) and `kube_pod_info`, and that the Service has endpoints.

**The backend logs a flow-series budget warning.**
`beyla_network_flow_bytes_total` has more series than `--flow-series-budget`, usually because the [Beyla cardinality profile](beyla-cardinality.md) isn't applied.
