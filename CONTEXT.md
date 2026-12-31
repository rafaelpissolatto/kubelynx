# KubeLynx

A lightweight, open-source visualization UI that renders in-cluster Kubernetes network traffic by reading eBPF network telemetry that Grafana Beyla already exports to Prometheus. It is a pure consumer of existing telemetry — it does not scrape endpoints, generate new metrics, or add agents/sidecars to the cluster.

## Language

**Workload**:
What a node in KubeLynx's graph stands for, unless it has another `kind` — a Kubernetes owner object (Deployment, ReplicaSet, DaemonSet, or StatefulSet) plus its namespace, matching exactly what Beyla's network flow metrics report (`k8s.owner.name` + `k8s.namespace`). This is what KubeLynx actually observes traffic between.
_Avoid_: Service — see below, a distinct concept.

**Service**:
The Kubernetes API object that gives Workloads a stable address. With the Istio source, it can be drawn between callers and Workloads, and requests that no Workload took end at it. A Flow still runs from Workload to Workload, and names the Services it went through. Beyla names a Service only on traffic captured before NAT, without linking it to a Workload, so its graph has no Service nodes. See ADR 0009 (not built yet: until then every node is a Workload or the "Other namespaces" node).
_Avoid_: "service" for a Workload; showing a Service without its `svc/` prefix.

**External host**:
A host outside the cluster that an Istio ServiceEntry declares. It is a node only with the Istio source, in the ServiceEntry's namespace. Hosts nobody declared aren't shown, because Istio doesn't name them. See ADR 0009 (not built yet).
_Avoid_: "external" for the "Other namespaces" node; "egress" for the node.

**Hop**:
One drawn line of a Flow that goes through a Service: caller to Service, or Service to Workload. Several Flows can share one. It is never counted as a Flow. See ADR 0009 (not built yet).

**Flow security** (mTLS status):
Whether a Flow's traffic was mutually-TLS-encrypted, as reported by Istio's `connection_security_policy` label. Only the Istio source can observe it; Beyla can't, so a Beyla Flow has no security value at all (absent, not "unknown"). One of:
- `mutual_tls`: all of the Flow's rate carried `connection_security_policy="mutual_tls"`.
- `none`: all of it carried `none` (plaintext).
- `mixed`: both `mutual_tls` and `none` carried non-zero rate; `mtlsRatio` gives the `mutual_tls` share.
- `unknown`: the label was missing or `unknown` on every sample.
_Avoid_: "secure"/"insecure" in the UI; say mTLS / plaintext. Added to the `/api/topology` contract by issue #90 as optional fields (see ADR 0002's amendment).

**Flow outcomes** (error rate):
How a Flow's requests ended, summed per outcome class from Istio's `istio_requests_total` labels: `2xx`/`3xx`/`4xx`/`5xx` (and the rare `1xx`) from `response_code`, `grpc_error` when `grpc_response_status` is set and not `0` (OK), and `no_response` when `response_code` is `0`. A Flow's **error rate** is the per-second rate of its `5xx`, `grpc_error` and `no_response` outcomes; 4xx is not an error. Its **error %** is error rate over the Flow's rate, computed in the UI, and drawn as a *warning* or *critical* edge at configurable thresholds (default 1 % / 5 %). Only HTTP/gRPC Flows of the Istio source have outcomes; a TCP or Beyla Flow has none (absent, shown as "n/a", never 0 %). Added by issue #91 as optional `/api/topology` fields (see ADR 0002's amendment).
_Avoid_: showing raw response codes per edge; "failure rate" for 4xx.

**Team**:
A named entry in the access rules that gives the users and identity-provider groups it lists a set of namespaces to see. It exists only in KubeLynx's configuration. Someone in several Teams sees all of their namespaces combined. See ADR 0007.
_Avoid_: "group" for this (a group comes from the identity provider, and a Team refers to it); "tenant"; "role".

**Admin**:
A signed-in user the access rules let see every namespace, listed by user or by group. It's only about what they see: KubeLynx is read-only, so an Admin can't change anything. See ADR 0007.
_Avoid_: Using it for the operator who installs and configures KubeLynx.

**"Other namespaces" node**:
The single node that stands in for every Workload outside a user's namespaces when access rules are on with `otherNamespaces: mask`. It keeps the user's Flows visible without naming who is on the other end. Like a Service or an External host, it isn't a Workload. See ADR 0007.
_Avoid_: "external", "unknown" (the backend knows the Workload and withholds it); showing how many Workloads or namespaces it stands for.

**Past view**:
The graph as it was at one moment in the past, read from what Prometheus still holds. It doesn't refresh. See ADR 0008 (not built yet).
_Avoid_: "snapshot" (KubeLynx stores nothing); "replay".

**Comparison**:
Two graphs of the same namespaces, protocol and source at two moments, with each Flow marked *new*, *vanished* or *changed* when it differs. *Vanished* means no traffic was seen at the later moment, not that a Workload was deleted. See ADR 0008 (not built yet).
_Avoid_: "diff" in the UI; "removed" or "deleted" for a vanished Flow.
