package topology_test

import (
	"context"
	"fmt"
	"maps"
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

// ownerKindAPI fakes Prometheus with one response for the flow query and
// another for the kube-state-metrics owner-kind lookup (any query naming
// kube_pod_owner or kube_replicaset_owner), and records every query seen.
// It differs from newFakeAPI by answering the two queries differently.
type ownerKindAPI struct {
	mu      sync.Mutex
	queries []string
}

func (f *ownerKindAPI) kindQueries() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, q := range f.queries {
		if isOwnerKindQuery(q) {
			out = append(out, q)
		}
	}
	return out
}

func isOwnerKindQuery(q string) bool {
	return strings.Contains(q, "kube_pod_owner") || strings.Contains(q, "kube_replicaset_owner")
}

// kindResponse is the fake's answer to the owner-kind lookup.
type kindResponse struct {
	body   string
	status int
	delay  time.Duration
}

func newOwnerKindAPI(t *testing.T, flowBody string, kind kindResponse) (promv1.API, *ownerKindAPI) {
	t.Helper()
	if kind.status == 0 {
		kind.status = http.StatusOK
	}
	f := &ownerKindAPI{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			t.Errorf("parsing form: %v", err)
			return
		}
		q := r.FormValue("query")
		f.mu.Lock()
		f.queries = append(f.queries, q)
		f.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if isOwnerKindQuery(q) {
			select {
			case <-time.After(kind.delay):
			case <-r.Context().Done():
				return
			}
			w.WriteHeader(kind.status)
			fmt.Fprint(w, kind.body)
			return
		}
		fmt.Fprint(w, flowBody)
	}))
	t.Cleanup(srv.Close)
	client, err := promapi.NewClient(promapi.Config{Address: srv.URL})
	if err != nil {
		t.Fatalf("creating prometheus client: %v", err)
	}
	return promv1.NewAPI(client), f
}

// kindResult renders a vector of owner-kind samples, each given as
// "namespace/owner_name=owner_kind".
func kindResult(entries ...string) string {
	parts := make([]string, 0, len(entries))
	for _, e := range entries {
		id, kind, _ := strings.Cut(e, "=")
		ns, name, _ := strings.Cut(id, "/")
		parts = append(parts, fmt.Sprintf(
			`{"metric":{"namespace":%q,"owner_name":%q,"owner_kind":%q},"value":[1700000000,"1"]}`,
			ns, name, kind))
	}
	return `{"status":"success","data":{"resultType":"vector","result":[` + strings.Join(parts, ",") + `]}}`
}

// istioFlowResult renders one istio_requests_total sample from src to dst,
// each given as "namespace/workload".
func istioFlowResult(src, dst string) string {
	srcNS, srcName, _ := strings.Cut(src, "/")
	dstNS, dstName, _ := strings.Cut(dst, "/")
	return fmt.Sprintf(`{"status":"success","data":{"resultType":"vector","result":[{"metric":{`+
		`"source_workload":%q,"source_workload_namespace":%q,`+
		`"destination_workload":%q,"destination_workload_namespace":%q,`+
		`"request_protocol":"http","response_code":"200"},"value":[1700000000,"1"]}]}}`,
		srcName, srcNS, dstName, dstNS)
}

func nodeKinds(g topology.Graph) map[string]string {
	kinds := map[string]string{}
	for _, n := range g.Nodes {
		kinds[n.ID] = n.OwnerKind
	}
	return kinds
}

func assertKinds(t *testing.T, g topology.Graph, want map[string]string) {
	t.Helper()
	if got := nodeKinds(g); !maps.Equal(got, want) {
		t.Errorf("node kinds = %v, want %v", got, want)
	}
}

func buildIstio(t *testing.T, api promv1.API, namespace string) topology.Graph {
	t.Helper()
	g, err := topology.BuildTopology(context.Background(), api, []string{namespace}, topology.ProtocolAll, topology.DefaultProtocolClasses(), topology.DefaultPortCardinality(), topology.SourceIstio, topology.FullScope())
	if err != nil {
		t.Fatalf("BuildTopology: %v", err)
	}
	return g
}

func TestBuildTopology_Istio_OwnerKindFromKubeStateMetrics(t *testing.T) {
	api, fake := newOwnerKindAPI(t, istioHTTPResult, kindResponse{body: kindResult(
		"mesh-backend/backend=Deployment", "mesh-frontend/frontend=StatefulSet", "other/unrelated=DaemonSet")})

	g := buildIstio(t, api, "mesh-backend")

	assertKinds(t, g, map[string]string{"mesh-frontend/frontend": "StatefulSet", "mesh-backend/backend": "Deployment"})

	queries := fake.kindQueries()
	if len(queries) != 1 {
		t.Fatalf("want 1 owner-kind query, got %d: %q", len(queries), queries)
	}
	q := queries[0]
	for _, want := range []string{`kube_replicaset_owner{`, `owner_kind="Deployment"`, `kube_pod_owner{`, `owner_kind=~"StatefulSet|DaemonSet|Job"`} {
		if !strings.Contains(q, want) {
			t.Errorf("owner-kind query %q does not contain %q", q, want)
		}
	}
	// The filter is mesh-backend only, but frontend (a caller from
	// mesh-frontend) is a node too, so its namespace must be looked up.
	if !strings.Contains(q, `namespace=~"mesh-backend|mesh-frontend"`) {
		t.Errorf("owner-kind query %q does not cover every node's namespace, including the peer mesh-frontend outside the filter", q)
	}
}

func TestBuildTopology_Istio_OwnerKindQueryEscapesNamespaces(t *testing.T) {
	api, fake := newOwnerKindAPI(t, istioFlowResult("a|b/frontend", "weird.ns/backend"), kindResponse{body: kindResult(
		"a|b/frontend=Deployment", "weird.ns/backend=StatefulSet")})

	g := buildIstio(t, api, "weird.ns")

	assertKinds(t, g, map[string]string{"a|b/frontend": "Deployment", "weird.ns/backend": "StatefulSet"})
	queries := fake.kindQueries()
	if len(queries) != 1 {
		t.Fatalf("want 1 owner-kind query, got %d", len(queries))
	}
	// QuoteMeta then %q: the wire text carries `a\\|b` and `weird\\.ns`,
	// which PromQL reads back as the literal regex `a\|b|weird\.ns`.
	if !strings.Contains(queries[0], `namespace=~"a\\|b|weird\\.ns"`) {
		t.Errorf("owner-kind query %q does not escape regex metacharacters in namespace names", queries[0])
	}
}

func TestBuildTopology_Istio_OwnerKindMissingStaysEmpty(t *testing.T) {
	tests := []struct {
		name string
		kind kindResponse
	}{
		{"no kube-state-metrics series", kindResponse{body: kindResult()}},
		{"lookup query fails", kindResponse{body: `{"status":"error","errorType":"execution","error":"boom"}`, status: http.StatusInternalServerError}},
		{"series without owner labels", kindResponse{body: `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"namespace":"mesh-backend"},"value":[1700000000,"1"]}]}}`}},
		{"non-vector result", kindResponse{body: `{"status":"success","data":{"resultType":"scalar","result":[1700000000,"1"]}}`}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			api, _ := newOwnerKindAPI(t, istioHTTPResult, tt.kind)

			g := buildIstio(t, api, "mesh-backend")

			if len(g.Edges) != 1 {
				t.Fatalf("want the flow edge kept, got %d edges", len(g.Edges))
			}
			assertKinds(t, g, map[string]string{"mesh-frontend/frontend": "", "mesh-backend/backend": ""})
		})
	}
}

func TestBuildTopology_Istio_OwnerKindTimeoutKeepsGraph(t *testing.T) {
	topology.SetOwnerKindTimeout(t, 50*time.Millisecond)
	api, _ := newOwnerKindAPI(t, istioHTTPResult, kindResponse{body: kindResult("mesh-backend/backend=Deployment"), delay: 5 * time.Second})

	start := time.Now()
	g := buildIstio(t, api, "mesh-backend")

	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Errorf("BuildTopology took %v, want the lookup cut off by its timeout", elapsed)
	}
	if len(g.Edges) != 1 {
		t.Fatalf("want the flow edge kept, got %d edges", len(g.Edges))
	}
	assertKinds(t, g, map[string]string{"mesh-frontend/frontend": "", "mesh-backend/backend": ""})
}

func TestBuildTopology_Istio_OwnerKindConflictStaysEmpty(t *testing.T) {
	// backend: two kinds, then the first again; empty must stick.
	// frontend: the same kind twice (e.g. two kube-state-metrics jobs) is
	// not a conflict.
	api, _ := newOwnerKindAPI(t, istioHTTPResult, kindResponse{body: kindResult(
		"mesh-backend/backend=Deployment", "mesh-backend/backend=StatefulSet", "mesh-backend/backend=Deployment",
		"mesh-frontend/frontend=Deployment", "mesh-frontend/frontend=Deployment")})

	g := buildIstio(t, api, "mesh-backend")

	assertKinds(t, g, map[string]string{"mesh-frontend/frontend": "Deployment", "mesh-backend/backend": ""})
}

func TestBuildTopology_Beyla_SkipsOwnerKindLookup(t *testing.T) {
	api, fake := newOwnerKindAPI(t, fullAttributeResult, kindResponse{body: kindResult("demo-backend/backend=StatefulSet")})

	g, err := topology.BuildTopology(context.Background(), api, []string{"demo-backend"}, topology.ProtocolAll, topology.DefaultProtocolClasses(), topology.DefaultPortCardinality(), topology.SourceBeyla, topology.FullScope())
	if err != nil {
		t.Fatalf("BuildTopology: %v", err)
	}

	if q := fake.kindQueries(); len(q) != 0 {
		t.Errorf("Beyla reports its own owner kind; want no owner-kind query, got %q", q)
	}
	if got := nodeKinds(g)["demo-backend/backend"]; got != "Deployment" {
		t.Errorf("backend OwnerKind = %q, want Beyla's Deployment", got)
	}
}
