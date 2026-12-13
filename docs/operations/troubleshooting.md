# Troubleshooting

**The UI says "Prometheus unreachable".**
The backend got an error from Prometheus and answered `502`. Its log has the reason (`kubectl logs -n kubelynx deploy/kubelynx`). The usual causes:
- a wrong `prometheus.url`
- a NetworkPolicy blocking egress
- a `401`/`403` because the bearer token or Basic-auth Secret is missing or wrong

The startup log's `prometheus_auth` field shows which auth mode is active.

**"No workload traffic observed" for a namespace you know is busy.**
- **Check the source:** `GET /api/sources` lists only the sources that have data. Beyla needs `beyla_network_flow_bytes_total`; Istio needs `istio_requests_total` or `istio_tcp_*`.
- **Check the namespace:** with Istio, only namespaces enrolled in the mesh produce series.
- **Run the edge's PromQL yourself:** select any flow to see it, and run it in Prometheus.

**The namespace picker is empty with the Istio source.**
The picker lists namespaces from Beyla's metrics only. Choose **All namespaces**.

**Istio workloads show `Kind: —`.**
The kind comes from kube-state-metrics ([how](../architecture/telemetry-sources.md#workload-kind-from-kube-state-metrics)). Check that `kube_replicaset_owner` and `kube_pod_owner` exist in Prometheus, and that kube-state-metrics is scraped with `honor_labels: true`. Without it, the real namespace ends up in `exported_namespace` and nothing matches. Bare Pods, Argo Rollouts and CronJob Jobs never get a kind.

**With Istio, a waypoint node sits between two workloads in the TCP view.**
That's expected. ztunnel reports each hop (`frontend → waypoint`, `waypoint → backend`) separately. The HTTP/gRPC edge from the waypoint's metrics goes directly from `frontend` to `backend`.

**Requests denied by an AuthorizationPolicy don't show as errors.**
The waypoint rejects them before picking a backend, so Istio records the destination as `unknown`, and KubeLynx drops those samples. The edge just goes quiet (#130). Also, 4xx responses never count as errors.

**The backend logs a flow-series budget warning.**
`beyla_network_flow_bytes_total` has more series than `--flow-series-budget`, usually because the [Beyla cardinality profile](beyla-cardinality.md) isn't applied.
