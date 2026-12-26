package topology_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	promapi "github.com/prometheus/client_golang/api"
	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"

	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

// Issue #130: a waypoint that rejects a request before picking a backend
// pod reports destination_workload="unknown", but still names the
// destination Service. These tests drive BuildTopology against a fake
// Prometheus that answers the flow query, the kube-state-metrics Service
// lookup (any query naming kube_endpointslice_endpoints) and the owner-kind lookup
// differently.

type fallbackAPI struct {
	mu      sync.Mutex
	queries []string
}

func (f *fallbackAPI) all() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.queries...)
}

func (f *fallbackAPI) serviceQueries() []string {
	var out []string
	for _, q := range f.all() {
		if isServiceLookupQuery(q) {
			out = append(out, q)
		}
	}
	return out
}

func isServiceLookupQuery(q string) bool {
	return strings.Contains(q, "kube_endpointslice_endpoints")
}

// fallbackResponses are the fake's answers; a zero lookup answers with an
// empty vector.
type fallbackResponses struct {
	flow   string
	lookup kindResponse
	kinds  string
}

func newFallbackAPI(t *testing.T, r fallbackResponses) (promv1.API, *fallbackAPI) {
	t.Helper()
	if r.lookup.status == 0 {
		r.lookup.status = http.StatusOK
	}
	if r.lookup.body == "" {
		r.lookup.body = vectorResult()
	}
	if r.kinds == "" {
		r.kinds = vectorResult()
	}
	f := &fallbackAPI{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if err := req.ParseForm(); err != nil {
			t.Errorf("parsing form: %v", err)
			return
		}
		q := req.FormValue("query")
		f.mu.Lock()
		f.queries = append(f.queries, q)
		f.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch {
		case isServiceLookupQuery(q):
			select {
			case <-time.After(r.lookup.delay):
			case <-req.Context().Done():
				return
			}
			w.WriteHeader(r.lookup.status)
			fmt.Fprint(w, r.lookup.body)
		case isOwnerKindQuery(q):
			fmt.Fprint(w, r.kinds)
		default:
			fmt.Fprint(w, r.flow)
		}
	}))
	t.Cleanup(srv.Close)
	client, err := promapi.NewClient(promapi.Config{Address: srv.URL})
	if err != nil {
		t.Fatalf("creating prometheus client: %v", err)
	}
	return promv1.NewAPI(client), f
}

func vectorResult(samples ...string) string {
	return `{"status":"success","data":{"resultType":"vector","result":[` + strings.Join(samples, ",") + `]}}`
}

// rejected is an istio_requests_total sample from src ("ns/workload") to
// Service svc ("ns/name") that no backend workload was picked for.
func rejected(src, svc, code, rate string) string {
	srcNS, srcName, _ := strings.Cut(src, "/")
	svcNS, svcName, _ := strings.Cut(svc, "/")
	return fmt.Sprintf(`{"metric":{"reporter":"waypoint",`+
		`"source_workload":%q,"source_workload_namespace":%q,`+
		`"destination_workload":"unknown","destination_workload_namespace":"unknown",`+
		`"destination_service_name":%q,"destination_service_namespace":%q,`+
		`"request_protocol":"http","response_code":%q,"connection_security_policy":"mutual_tls"},"value":[1700000000,%q]}`,
		srcName, srcNS, svcName, svcNS, code, rate)
}

// resolved is an istio_requests_total sample whose backend was resolved.
func resolved(src, dst, svc, code, rate string) string {
	srcNS, srcName, _ := strings.Cut(src, "/")
	dstNS, dstName, _ := strings.Cut(dst, "/")
	svcNS, svcName, _ := strings.Cut(svc, "/")
	return fmt.Sprintf(`{"metric":{"reporter":"waypoint",`+
		`"source_workload":%q,"source_workload_namespace":%q,`+
		`"destination_workload":%q,"destination_workload_namespace":%q,`+
		`"destination_service_name":%q,"destination_service_namespace":%q,`+
		`"request_protocol":"http","response_code":%q,"connection_security_policy":"mutual_tls"},"value":[1700000000,%q]}`,
		srcName, srcNS, dstName, dstNS, svcName, svcNS, code, rate)
}

// endpointAddr is a kube_endpointslice_endpoints series: Service svc
// ("ns/name") has an endpoint backed by pod, in a slice named the way the
// EndpointSlice controller names it (<service>-<5 random characters>).
// The scrape's own endpoint="http" label is there too, as on the lab.
func endpointAddr(svc, pod string) string {
	return sliceAddr(svc, "x7c9q", pod)
}

func sliceAddr(svc, suffix, pod string) string {
	ns, name, _ := strings.Cut(svc, "/")
	return fmt.Sprintf(`{"metric":{"namespace":%q,"endpointslice":%q,"targetref_name":%q,"endpoint":"http"},"value":[1700000000,"1"]}`, ns, name+"-"+suffix, pod)
}

// podInfo is a kube_pod_info series: pod in ns, created by kind/name
// (e.g. "ReplicaSet/backend-7d4f9").
func podInfo(ns, pod, createdBy string) string {
	kind, name, _ := strings.Cut(createdBy, "/")
	return fmt.Sprintf(`{"metric":{"namespace":%q,"pod":%q,"created_by_kind":%q,"created_by_name":%q},"value":[1700000000,"1"]}`, ns, pod, kind, name)
}

// rsOwner is a kube_replicaset_owner series: ReplicaSet rs in ns is owned
// by Deployment deploy.
func rsOwner(ns, rs, deploy string) string {
	return fmt.Sprintf(`{"metric":{"namespace":%q,"replicaset":%q,"owner_kind":"Deployment","owner_name":%q},"value":[1700000000,"1"]}`, ns, rs, deploy)
}

func edgeBetween(g topology.Graph, src, dst string) (topology.Flow, bool) {
	for _, e := range g.Edges {
		if e.Source == src && e.Target == dst {
			return e, true
		}
	}
	return topology.Flow{}, false
}

func TestBuildTopology_Istio_RejectedRequest_CountsOnTheServicesWorkload(t *testing.T) {
	api, _ := newFallbackAPI(t, fallbackResponses{
		flow: vectorResult(rejected("mesh-frontend/frontend", "mesh-backend/backend", "403", "4")),
		lookup: kindResponse{body: vectorResult(
			endpointAddr("mesh-backend/backend", "backend-7d4f9-abcde"),
			podInfo("mesh-backend", "backend-7d4f9-abcde", "ReplicaSet/backend-7d4f9"),
			rsOwner("mesh-backend", "backend-7d4f9", "backend"),
		)},
	})

	g := buildIstio(t, api, topology.AllNamespaces)

	e, ok := edgeBetween(g, "mesh-frontend/frontend", "mesh-backend/backend")
	if !ok {
		t.Fatalf("want a frontend → backend edge for the rejected requests, got edges %+v", g.Edges)
	}
	if e.Rate != 4 {
		t.Errorf("edge rate = %v, want 4", e.Rate)
	}
	if got := e.Outcomes["4xx"]; got != 4 {
		t.Errorf("4xx outcome = %v, want 4 (outcomes %v)", got, e.Outcomes)
	}
	if e.ErrorRate == nil || *e.ErrorRate != 0 {
		t.Errorf("error rate = %v, want 0: a 4xx isn't an error (#136)", e.ErrorRate)
	}
	if e.Security != topology.SecurityMutualTLS {
		t.Errorf("security = %q, want %q", e.Security, topology.SecurityMutualTLS)
	}
	if len(g.Nodes) != 2 {
		t.Errorf("want 2 nodes (frontend, backend), got %+v", g.Nodes)
	}
}

// backendLookup answers the lookup for mesh-backend/backend with one pod
// of the backend Deployment.
func backendLookup() kindResponse {
	return kindResponse{body: vectorResult(
		endpointAddr("mesh-backend/backend", "backend-7d4f9-abcde"),
		podInfo("mesh-backend", "backend-7d4f9-abcde", "ReplicaSet/backend-7d4f9"),
		rsOwner("mesh-backend", "backend-7d4f9", "backend"),
	)}
}

func TestBuildTopology_Istio_RejectedAndServedRequests_ShareOneEdge(t *testing.T) {
	api, _ := newFallbackAPI(t, fallbackResponses{
		flow: vectorResult(
			resolved("mesh-frontend/frontend", "mesh-backend/backend", "mesh-backend/backend", "200", "6"),
			rejected("mesh-frontend/frontend", "mesh-backend/backend", "403", "2"),
		),
		lookup: backendLookup(),
	})

	g := buildIstio(t, api, topology.AllNamespaces)

	if len(g.Edges) != 1 {
		t.Fatalf("want one frontend → backend edge, got %+v", g.Edges)
	}
	e := g.Edges[0]
	if e.Rate != 8 {
		t.Errorf("edge rate = %v, want 8 (6 served + 2 rejected)", e.Rate)
	}
	if e.Outcomes["2xx"] != 6 || e.Outcomes["4xx"] != 2 {
		t.Errorf("outcomes = %v, want 2xx 6 and 4xx 2", e.Outcomes)
	}
}

func TestBuildTopology_Istio_RejectedRequest_SplitsEvenlyAcrossTheServicesWorkloads(t *testing.T) {
	// A canary: the Service selects pods of two Deployments, and a
	// StatefulSet pod is behind it too.
	api, _ := newFallbackAPI(t, fallbackResponses{
		flow: vectorResult(rejected("mesh-frontend/frontend", "mesh-backend/backend", "403", "6")),
		lookup: kindResponse{body: vectorResult(
			endpointAddr("mesh-backend/backend", "backend-7d4f9-abcde"),
			endpointAddr("mesh-backend/backend", "backend-7d4f9-fghij"),
			endpointAddr("mesh-backend/backend", "backend-canary-5c8b2-klmno"),
			endpointAddr("mesh-backend/backend", "backend-cache-0"),
			podInfo("mesh-backend", "backend-7d4f9-abcde", "ReplicaSet/backend-7d4f9"),
			podInfo("mesh-backend", "backend-7d4f9-fghij", "ReplicaSet/backend-7d4f9"),
			podInfo("mesh-backend", "backend-canary-5c8b2-klmno", "ReplicaSet/backend-canary-5c8b2"),
			podInfo("mesh-backend", "backend-cache-0", "StatefulSet/backend-cache"),
			rsOwner("mesh-backend", "backend-7d4f9", "backend"),
			rsOwner("mesh-backend", "backend-canary-5c8b2", "backend-canary"),
		)},
	})

	g := buildIstio(t, api, topology.AllNamespaces)

	for _, dst := range []string{"mesh-backend/backend", "mesh-backend/backend-canary", "mesh-backend/backend-cache"} {
		e, ok := edgeBetween(g, "mesh-frontend/frontend", dst)
		if !ok {
			t.Errorf("want an edge to %s, got %+v", dst, g.Edges)
			continue
		}
		// One share per workload, not per pod: backend's two pods don't
		// give it two shares.
		if e.Rate != 2 || e.Outcomes["4xx"] != 2 {
			t.Errorf("edge to %s: rate %v, 4xx %v; want 2 and 2", dst, e.Rate, e.Outcomes["4xx"])
		}
	}
	if len(g.Edges) != 3 {
		t.Errorf("want 3 edges, got %d: %+v", len(g.Edges), g.Edges)
	}
}

func TestBuildTopology_Istio_RejectedRequest_DroppedWhenTheLookupFindsNothing(t *testing.T) {
	served := resolved("mesh-frontend/frontend", "mesh-backend/backend", "mesh-backend/backend", "200", "6")
	tests := []struct {
		name   string
		lookup kindResponse
	}{
		{"no kube-state-metrics series", kindResponse{body: vectorResult()}},
		{"lookup query fails", kindResponse{body: `{"status":"error","errorType":"execution","error":"boom"}`, status: http.StatusInternalServerError}},
		{"non-vector result", kindResponse{body: `{"status":"success","data":{"resultType":"scalar","result":[1700000000,"1"]}}`}},
		{"Service has no endpoints", kindResponse{body: vectorResult(
			podInfo("mesh-backend", "backend-7d4f9-abcde", "ReplicaSet/backend-7d4f9"),
			rsOwner("mesh-backend", "backend-7d4f9", "backend"))}},
		{"endpoint pod in another namespace", kindResponse{body: vectorResult(
			endpointAddr("mesh-backend/backend", "backend-7d4f9-abcde"),
			podInfo("elsewhere", "backend-7d4f9-abcde", "StatefulSet/other"))}},
		{"slice of another Service whose name starts the same", kindResponse{body: vectorResult(
			sliceAddr("mesh-backend/backend-extra", "ab12c", "backend-7d4f9-abcde"),
			podInfo("mesh-backend", "backend-7d4f9-abcde", "StatefulSet/backend-extra"))}},
		{"bare pod", kindResponse{body: vectorResult(
			endpointAddr("mesh-backend/backend", "backend-7d4f9-abcde"),
			podInfo("mesh-backend", "backend-7d4f9-abcde", "<none>/<none>"))}},
		{"ReplicaSet with no Deployment", kindResponse{body: vectorResult(
			endpointAddr("mesh-backend/backend", "backend-7d4f9-abcde"),
			podInfo("mesh-backend", "backend-7d4f9-abcde", "ReplicaSet/backend-7d4f9"))}},
		{"Job pod", kindResponse{body: vectorResult(
			// A CronJob's Job is named report-28123, but Istio names the
			// workload after the CronJob: don't invent a node for it.
			endpointAddr("mesh-backend/backend", "report-28123-xk2p9"),
			podInfo("mesh-backend", "report-28123-xk2p9", "Job/report-28123"))}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			api, _ := newFallbackAPI(t, fallbackResponses{
				flow: vectorResult(
					served,
					rejected("mesh-frontend/frontend", "mesh-backend/backend", "403", "2"),
				),
				lookup: tt.lookup,
			})

			g := buildIstio(t, api, topology.AllNamespaces)

			// Only the served requests count; the rejected ones are
			// dropped as before #130 (a resolved lookup would give 8).
			if len(g.Edges) != 1 || g.Edges[0].Rate != 6 {
				t.Errorf("want only the served edge (rate 6), got %+v", g.Edges)
			}
			if len(g.Nodes) != 2 {
				t.Errorf("want 2 nodes, got %+v", g.Nodes)
			}
		})
	}
}

func TestBuildTopology_Istio_ServiceLookupTimeoutKeepsGraph(t *testing.T) {
	topology.SetServiceLookupTimeout(t, 50*time.Millisecond)
	api, _ := newFallbackAPI(t, fallbackResponses{
		flow: vectorResult(
			resolved("mesh-frontend/frontend", "mesh-backend/backend", "mesh-backend/backend", "200", "6"),
			rejected("mesh-frontend/frontend", "mesh-backend/backend", "403", "2"),
		),
		lookup: kindResponse{body: backendLookup().body, delay: 5 * time.Second},
	})

	start := time.Now()
	g := buildIstio(t, api, topology.AllNamespaces)

	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Errorf("BuildTopology took %v, want the lookup cut off by its timeout", elapsed)
	}
	if len(g.Edges) != 1 || g.Edges[0].Rate != 6 {
		t.Errorf("want only the served rate (6) after a timed-out lookup, got %+v", g.Edges)
	}
}

func TestBuildTopology_Istio_NoRejectedRequests_SendsNoServiceLookup(t *testing.T) {
	api, fake := newFallbackAPI(t, fallbackResponses{
		flow:   vectorResult(resolved("mesh-frontend/frontend", "mesh-backend/backend", "mesh-backend/backend", "200", "6")),
		lookup: backendLookup(),
	})

	buildIstio(t, api, topology.AllNamespaces)

	if q := fake.serviceQueries(); len(q) != 0 {
		t.Errorf("want no Service lookup without rejected requests, got %q", q)
	}
}

func TestBuildTopology_Istio_ServiceLookup_NamesTheRejectedServices(t *testing.T) {
	api, fake := newFallbackAPI(t, fallbackResponses{
		flow: vectorResult(
			rejected("mesh-frontend/frontend", "mesh-backend/backend", "403", "2"),
			rejected("mesh-frontend/frontend", "mesh-backend/backend", "503", "1"),
			rejected("mesh-frontend/frontend", "payments/ledger", "403", "1"),
		),
		lookup: backendLookup(),
	})

	buildIstio(t, api, topology.AllNamespaces)

	queries := fake.serviceQueries()
	if len(queries) != 1 {
		t.Fatalf("want one Service lookup for every rejected Service, got %d: %q", len(queries), queries)
	}
	for _, want := range []string{`kube_endpointslice_endpoints{`, `kube_pod_info{`, `kube_replicaset_owner{`, `"mesh-backend|payments"`, `endpointslice=~"(backend|ledger)-[a-z0-9]{5}"`,
		// Pods are joined by name, and only the Services' own pods are read.
		`targetref_kind="Pod"`, `on (namespace, pod)`} {
		if !strings.Contains(queries[0], want) {
			t.Errorf("Service lookup %q does not contain %q", queries[0], want)
		}
	}
}

func TestBuildTopology_Istio_UnresolvedSourceNoServiceOrTCP_StillDropped(t *testing.T) {
	noService := `{"metric":{"source_workload":"frontend","source_workload_namespace":"mesh-frontend",` +
		`"destination_workload":"unknown","destination_workload_namespace":"unknown",` +
		`"request_protocol":"http","response_code":"403"},"value":[1700000000,"2"]}`
	unknownSource := `{"metric":{"source_workload":"unknown","source_workload_namespace":"unknown",` +
		`"destination_workload":"unknown","destination_workload_namespace":"unknown",` +
		`"destination_service_name":"backend","destination_service_namespace":"mesh-backend",` +
		`"request_protocol":"http","response_code":"403"},"value":[1700000000,"2"]}`
	// TCP: a ztunnel L4 deny never opens the connection, so a TCP series
	// with no destination workload isn't a rejected request (out of scope).
	tcp := `{"metric":{"source_workload":"frontend","source_workload_namespace":"mesh-frontend",` +
		`"destination_workload":"unknown","destination_workload_namespace":"unknown",` +
		`"destination_service_name":"backend","destination_service_namespace":"mesh-backend",` +
		`"request_protocol":"tcp"},"value":[1700000000,"2"]}`
	api, fake := newFallbackAPI(t, fallbackResponses{
		flow:   vectorResult(noService, unknownSource, tcp),
		lookup: backendLookup(),
	})

	g := buildIstio(t, api, topology.AllNamespaces)

	if len(g.Edges) != 0 || len(g.Nodes) != 0 {
		t.Errorf("want an empty graph, got nodes %+v edges %+v", g.Nodes, g.Edges)
	}
	if q := fake.serviceQueries(); len(q) != 0 {
		t.Errorf("want no Service lookup, got %q", q)
	}
}

func TestBuildTopology_Istio_RejectedRequest_BackendGetsItsKind(t *testing.T) {
	api, _ := newFallbackAPI(t, fallbackResponses{
		flow:   vectorResult(rejected("mesh-frontend/frontend", "mesh-backend/backend", "403", "2")),
		lookup: backendLookup(),
		kinds:  kindResult("mesh-backend/backend=Deployment", "mesh-frontend/frontend=Deployment"),
	})

	g := buildIstio(t, api, topology.AllNamespaces)

	assertKinds(t, g, map[string]string{"mesh-frontend/frontend": "Deployment", "mesh-backend/backend": "Deployment"})
}

func TestBuildTopology_Istio_NamespaceFilter_FetchesRequestsRejectedIntoIt(t *testing.T) {
	tests := []struct {
		name       string
		namespaces []string
		protocol   string
		want       []string
	}{
		{"one namespace", []string{"mesh-backend"}, topology.ProtocolAll,
			[]string{`destination_service_namespace=~"mesh-backend"`}},
		{"several namespaces", []string{"mesh-backend", "payments"}, topology.ProtocolAll,
			[]string{`destination_service_namespace=~"mesh-backend|payments"`}},
		{"protocol filter", []string{"mesh-backend"}, topology.ProtocolHTTP,
			[]string{`destination_service_namespace=~"mesh-backend"`, `request_protocol="http"`}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			api, fake := newFallbackAPI(t, fallbackResponses{flow: vectorResult()})

			if _, err := topology.BuildTopology(context.Background(), api, tt.namespaces, tt.protocol, topology.DefaultProtocolClasses(), topology.DefaultPortCardinality(), topology.SourceIstio, topology.FullScope()); err != nil {
				t.Fatalf("BuildTopology: %v", err)
			}

			// A rejected request into a filtered namespace has
			// destination_workload_namespace "unknown", so only its
			// Service namespace can match the filter.
			branch := serviceNamespaceBranch(t, fake.all()[0])
			for _, want := range append([]string{`istio_requests_total{`, `destination_workload=~"|unknown"`}, tt.want...) {
				if !strings.Contains(branch, want) {
					t.Errorf("Service-namespace branch %q does not contain %q", branch, want)
				}
			}
		})
	}
}

// serviceNamespaceBranch returns the one "or" branch of the flow query
// that matches destination_service_namespace, failing unless exactly one
// does (TCP must not get one).
func serviceNamespaceBranch(t *testing.T, flow string) string {
	t.Helper()
	var found []string
	for _, branch := range strings.Split(flow, " or ") {
		if strings.Contains(branch, "destination_service_namespace") {
			found = append(found, branch)
		}
	}
	if len(found) != 1 {
		t.Fatalf("want one Service-namespace branch, on istio_requests_total only, got %d in %q", len(found), flow)
	}
	return found[0]
}

func TestBuildTopology_Istio_AllNamespaces_NoServiceNamespaceBranch(t *testing.T) {
	api, fake := newFallbackAPI(t, fallbackResponses{flow: vectorResult()})

	buildIstio(t, api, topology.AllNamespaces)

	if flow := fake.all()[0]; strings.Contains(flow, "destination_service_namespace") {
		t.Errorf("flow query %q: with all namespaces nothing is filtered, so no extra branch is needed", flow)
	}
}

func TestBuildTopology_Istio_RejectedRequest_DrillDownCoversTheRejectedSeries(t *testing.T) {
	api, _ := newFallbackAPI(t, fallbackResponses{
		flow: vectorResult(
			rejected("mesh-frontend/frontend", "mesh-backend/backend", "403", "2"),
			resolved("mesh-frontend/frontend", "payments/ledger", "payments/ledger", "200", "1"),
		),
		lookup: backendLookup(),
	})

	g := buildIstio(t, api, topology.AllNamespaces)

	e, ok := edgeBetween(g, "mesh-frontend/frontend", "mesh-backend/backend")
	if !ok {
		t.Fatalf("want a frontend → backend edge, got %+v", g.Edges)
	}
	want := `sum(` +
		`rate(istio_requests_total{source_workload="frontend",source_workload_namespace="mesh-frontend",destination_workload="backend",destination_workload_namespace="mesh-backend",request_protocol="http"}[1m])` +
		` or rate(istio_requests_total{source_workload="frontend",source_workload_namespace="mesh-frontend",destination_workload=~"|unknown",destination_service_name="backend",destination_service_namespace="mesh-backend",request_protocol="http"}[1m])` +
		`)`
	if e.Query != want {
		t.Errorf("drill-down query\n got %s\nwant %s", e.Query, want)
	}

	served, _ := edgeBetween(g, "mesh-frontend/frontend", "payments/ledger")
	if strings.Contains(served.Query, "destination_service_name") {
		t.Errorf("an edge with no rejected requests keeps its query, got %s", served.Query)
	}
}

func TestBuildTopology_Istio_RejectedToANonServiceHost_SendsNoLookup(t *testing.T) {
	// Egress to a ServiceEntry host also has destination_workload
	// "unknown", but its "Service" is a hostname no EndpointSlice is named
	// after. Looking it up on every poll would only cost a query.
	api, fake := newFallbackAPI(t, fallbackResponses{
		flow: vectorResult(
			rejected("mesh-frontend/frontend", "mesh-frontend/api.stripe.com", "200", "3"),
			rejected("mesh-frontend/frontend", "mesh-frontend/"+strings.Repeat("a", 64), "403", "1"),
			rejected("mesh-frontend/frontend", "mesh-frontend/Backend", "403", "1"),
			// Istio's own placeholder, not a Service name.
			rejected("mesh-frontend/frontend", "mesh-frontend/unknown", "403", "1"),
		),
		lookup: backendLookup(),
	})

	g := buildIstio(t, api, topology.AllNamespaces)

	if q := fake.serviceQueries(); len(q) != 0 {
		t.Errorf("want no Service lookup for names that can't be a Kubernetes Service, got %q", q)
	}
	if len(g.Edges) != 0 {
		t.Errorf("want those samples dropped, got %+v", g.Edges)
	}
}

func TestBuildTopology_Istio_ResolvedWorkloadWithUnknownNamespace_StillDropped(t *testing.T) {
	// Only an unresolved destination_workload means "no backend picked";
	// the drill-down and the namespace-filter branch match exactly that.
	partial := `{"metric":{"source_workload":"frontend","source_workload_namespace":"mesh-frontend",` +
		`"destination_workload":"backend","destination_workload_namespace":"unknown",` +
		`"destination_service_name":"backend","destination_service_namespace":"mesh-backend",` +
		`"request_protocol":"http","response_code":"403"},"value":[1700000000,"2"]}`
	api, fake := newFallbackAPI(t, fallbackResponses{flow: vectorResult(partial), lookup: backendLookup()})

	g := buildIstio(t, api, topology.AllNamespaces)

	if len(g.Edges) != 0 {
		t.Errorf("want the sample dropped, got %+v", g.Edges)
	}
	if q := fake.serviceQueries(); len(q) != 0 {
		t.Errorf("want no Service lookup, got %q", q)
	}
}

func TestBuildTopology_Istio_SplitService_DrillDownOnEachEdgeCoversTheService(t *testing.T) {
	api, _ := newFallbackAPI(t, fallbackResponses{
		flow: vectorResult(rejected("mesh-frontend/frontend", "mesh-backend/backend", "403", "6")),
		lookup: kindResponse{body: vectorResult(
			endpointAddr("mesh-backend/backend", "backend-7d4f9-abcde"),
			endpointAddr("mesh-backend/backend", "backend-canary-5c8b2-klmno"),
			podInfo("mesh-backend", "backend-7d4f9-abcde", "ReplicaSet/backend-7d4f9"),
			podInfo("mesh-backend", "backend-canary-5c8b2-klmno", "ReplicaSet/backend-canary-5c8b2"),
			rsOwner("mesh-backend", "backend-7d4f9", "backend"),
			rsOwner("mesh-backend", "backend-canary-5c8b2", "backend-canary"),
		)},
	})

	g := buildIstio(t, api, topology.AllNamespaces)

	// Each edge shows its share (3), but its query's rejected term is the
	// Service's whole rejected rate (ADR 0002 amendment, issue #130).
	for _, dst := range []string{"backend", "backend-canary"} {
		e, ok := edgeBetween(g, "mesh-frontend/frontend", "mesh-backend/"+dst)
		if !ok {
			t.Fatalf("want an edge to %s, got %+v", dst, g.Edges)
		}
		if e.Rate != 3 {
			t.Errorf("edge to %s: rate %v, want 3", dst, e.Rate)
		}
		for _, want := range []string{
			`destination_workload="` + dst + `"`,
			`destination_workload=~"|unknown",destination_service_name="backend",destination_service_namespace="mesh-backend"`,
		} {
			if !strings.Contains(e.Query, want) {
				t.Errorf("edge to %s: query %s does not contain %s", dst, e.Query, want)
			}
		}
	}
}
