# Tech debt

Known gaps we chose not to fix yet. Each entry says where it came from and what would make it worth doing. When one gets picked up, open a GitHub issue and remove it from here.

## Istio owner-kind lookup (from the #132 review)

### Cache the kube-state-metrics lookup
`fillOwnerKinds` (`internal/topology/ownerkind.go`) runs one `max by` query over `kube_pod_owner`/`kube_replicaset_owner` on every Istio topology request, so once per UI poll (15s). `kube_pod_owner` has one series per pod, so the cost grows with the number of pods in the graph's namespaces. Ownership rarely changes, so a 30–60s cache keyed by the namespace set would remove most of these round-trips. The Service lookup for rejected requests (`resolveServiceWorkloads`, issue #130) has the same shape and could share that cache. It runs on every poll while a deny is active. It reads only the named Services' slices and pods, but its `kube_replicaset_owner` part is scoped by namespace only, so it returns every ReplicaSet in those namespaces, including old revisions.
**Not done because:** it's cheap on the lab, it has a 3s timeout, and a cache adds state to a request path that has none.
**Revisit when:** the query shows up as slow on a large cluster, or "All namespaces" over Istio gets heavy.

### Run the lookup alongside the flow query
The lookup runs after the flow query, because its namespaces come from the flow query's nodes. Running both at once would mean looking up every filtered namespace in advance and would still miss peers outside the filter.
**Not done because:** the 3s timeout already limits the added latency.
**Revisit when:** Istio `/api/topology` latency matters (for example with a slow remote Prometheus).

### Multi-cluster Prometheus (`cluster` label)
Behind Thanos or another multi-cluster setup, `max by (namespace, owner_name, owner_kind)` merges workloads with the same name from different clusters. Different kinds then conflict and the kind goes empty. The flow queries (Beyla and Istio) ignore `cluster` too, so this is one instance of a project-wide gap.
**Revisit when:** multi-cluster support is designed; it should cover flows and kinds together.

### No log-level flag
`fillOwnerKinds` logs `owner-kind lookup matched no workload` at debug level, for the `honor_labels` case. KubeLynx has no `-log-level` flag, so slog stays at info and nobody can see that message.
**Revisit when:** the next debug-only diagnostic is added, or someone has trouble finding a missing-kind problem. A `-log-level` flag plus a chart value would fix it.

### Shared fake-Prometheus test helper
`ownerkind_test.go` has its own `newOwnerKindAPI` because it answers the flow query and the lookup differently. `topology_test.go` has `newFakeAPI` plus several inline `httptest` servers that capture the query. One helper that takes a per-query handler could replace all of them.
**Revisit when:** the next test needs another variant.

### Empty namespace in the lookup regex
A node with an empty `Namespace` would add an empty alternative to the lookup's regex (`a||b`). It can't happen today, because both sources' `mapSample` drop samples without a namespace. It's noted here in case a future source maps nodes differently.
