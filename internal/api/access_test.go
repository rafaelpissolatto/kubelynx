package api_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	promapi "github.com/prometheus/client_golang/api"
	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"

	"github.com/rafaelpissolatto/kubelynx/internal/access"
	"github.com/rafaelpissolatto/kubelynx/internal/api"
	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

// unlimitedRequest is a request as the gate passes it on with sign-in off.
func unlimitedRequest(method, target string, body io.Reader) *http.Request {
	r := httptest.NewRequest(method, target, body)
	return r.WithContext(access.WithIdentity(r.Context(), access.Identity{Mode: access.ModeNone, Scope: topology.FullScope()}))
}

// headerAuth stands in for a sign-in mode.
type headerAuth struct{}

func (headerAuth) Authenticate(r *http.Request) (access.User, error) {
	name := r.Header.Get("Test-User")
	if name == "" {
		return access.User{}, errors.New("signed out")
	}
	return access.User{Name: name, Groups: r.Header.Values("Test-Group")}, nil
}

// The cluster: payments talks to orders and to itself, and orders talks to
// ledger, which the payments Team must never learn about.
const (
	beylaCluster = `
	  {"metric":{"k8s_src_owner_name":"web","k8s_src_namespace":"payments","k8s_dst_owner_name":"card-db","k8s_dst_namespace":"payments","transport":"TCP","dst_port":"5432"},"value":[1,"1"]},
	  {"metric":{"k8s_src_owner_name":"web","k8s_src_namespace":"payments","k8s_dst_owner_name":"orders-api","k8s_dst_namespace":"orders","transport":"TCP","dst_port":"8080"},"value":[1,"10"]},
	  {"metric":{"k8s_src_owner_name":"web","k8s_src_namespace":"payments","k8s_dst_owner_name":"orders-old","k8s_dst_namespace":"orders","transport":"TCP","dst_port":"8080"},"value":[1,"20"]},
	  {"metric":{"k8s_src_owner_name":"orders-api","k8s_src_namespace":"orders","k8s_dst_owner_name":"web","k8s_dst_namespace":"payments","transport":"TCP","dst_port":"8080"},"value":[1,"40"]},
	  {"metric":{"k8s_src_owner_name":"orders-api","k8s_src_namespace":"orders","k8s_dst_owner_name":"books","k8s_dst_namespace":"ledger","transport":"TCP","dst_port":"8080"},"value":[1,"80"]}`
	istioCluster = `
	  {"metric":{"source_workload":"web","source_workload_namespace":"payments","destination_workload":"orders-api","destination_workload_namespace":"orders","request_protocol":"http","response_code":"200","connection_security_policy":"mutual_tls"},"value":[1,"3"]},
	  {"metric":{"source_workload":"web","source_workload_namespace":"payments","destination_workload":"orders-old","destination_workload_namespace":"orders","request_protocol":"http","response_code":"500","connection_security_policy":"none"},"value":[1,"1"]},
	  {"metric":{"source_workload":"web","source_workload_namespace":"payments","destination_workload":"unknown","destination_workload_namespace":"unknown","destination_service_name":"orders-svc","destination_service_namespace":"orders","request_protocol":"http","response_code":"403","connection_security_policy":"mutual_tls"},"value":[1,"4"]},
	  {"metric":{"source_workload":"orders-api","source_workload_namespace":"orders","destination_workload":"web","destination_workload_namespace":"payments","request_protocol":"http","response_code":"200","connection_security_policy":"mutual_tls"},"value":[1,"5"]},
	  {"metric":{"source_workload":"orders-api","source_workload_namespace":"orders","destination_workload":"books","destination_workload_namespace":"ledger","request_protocol":"http","response_code":"200","connection_security_policy":"mutual_tls"},"value":[1,"6"]},
	  {"metric":{"source_workload":"orders-api","source_workload_namespace":"orders","destination_workload":"unknown","destination_workload_namespace":"unknown","destination_service_name":"books-svc","destination_service_namespace":"ledger","request_protocol":"http","response_code":"403","connection_security_policy":"mutual_tls"},"value":[1,"7"]}`
	serviceLookup = `
	  {"metric":{"namespace":"orders","endpointslice":"orders-svc-abcde","targetref_name":"p1"},"value":[1,"1"]},
	  {"metric":{"namespace":"orders","endpointslice":"orders-svc-abcde","targetref_name":"p2"},"value":[1,"1"]},
	  {"metric":{"namespace":"orders","pod":"p1","created_by_kind":"StatefulSet","created_by_name":"orders-api"},"value":[1,"1"]},
	  {"metric":{"namespace":"orders","pod":"p2","created_by_kind":"StatefulSet","created_by_name":"orders-old"},"value":[1,"1"]}`
	ownerKindLookup = `
	  {"metric":{"namespace":"payments","owner_name":"web","owner_kind":"Deployment"},"value":[1,"1"]},
	  {"metric":{"namespace":"orders","owner_name":"orders-api","owner_kind":"StatefulSet"},"value":[1,"1"]}`
)

// clusterProm answers every flow query with the whole cluster, whatever its
// matchers say: nothing here may depend on PromQL alone to keep a namespace
// hidden. It records the queries for the tests that check those too.
func clusterProm(t *testing.T) (promv1.API, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var queries []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.Path, "/label/") {
			fmt.Fprint(w, `{"status":"success","data":["ledger","orders","payments","payments-eu"]}`)
			return
		}
		if err := r.ParseForm(); err != nil {
			t.Errorf("parsing form: %v", err)
			return
		}
		q := r.FormValue("query")
		mu.Lock()
		queries = append(queries, q)
		mu.Unlock()
		if strings.HasSuffix(r.URL.Path, "/query_range") {
			fmt.Fprint(w, `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{},"values":[[1,"5"]]}]}}`)
			return
		}
		result := beylaCluster
		switch {
		case strings.Contains(q, "kube_endpointslice_endpoints"):
			result = serviceLookup
		case strings.Contains(q, "kube_"):
			result = ownerKindLookup
		case strings.Contains(q, "istio_"):
			result = istioCluster
		}
		fmt.Fprintf(w, `{"status":"success","data":{"resultType":"vector","result":[%s]}}`, result)
	}))
	t.Cleanup(srv.Close)
	client, err := promapi.NewClient(promapi.Config{Address: srv.URL})
	if err != nil {
		t.Fatalf("creating prometheus client: %v", err)
	}
	return promv1.NewAPI(client), func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), queries...)
	}
}

func testConfig(prom promv1.API) api.Config {
	return api.Config{
		Prometheus:      prom,
		ProtocolClasses: topology.DefaultProtocolClasses(),
		PortCardinality: topology.DefaultPortCardinality(),
		RefreshInterval: 15 * time.Second,
		ErrorThresholds: api.ErrorThresholds{WarnPercent: 1, CriticalPercent: 5},
	}
}

func newApp(t *testing.T, prom promv1.API, auth access.Authenticator, rulesJSON string) http.Handler {
	t.Helper()
	mode, path := access.ModeNone, ""
	if auth != nil {
		mode = "test"
	}
	if rulesJSON != "" {
		path = filepath.Join(t.TempDir(), "rules.json")
		if err := os.WriteFile(path, []byte(rulesJSON), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	rules, err := access.LoadRules(path)
	if err != nil {
		t.Fatalf("LoadRules: %v", err)
	}
	gate, err := access.NewGate(mode, auth, rules)
	if err != nil {
		t.Fatalf("NewGate: %v", err)
	}
	return api.NewHandler(testConfig(prom), gate, http.NotFoundHandler())
}

func rulesWith(others string) string {
	return fmt.Sprintf(`{
	  "admins": {"groups": ["platform"]},
	  "teams": [
	    {"name": "payments", "groups": ["payments"], "namespaces": ["payments", "payments-*"]},
	    {"name": "orders", "groups": ["orders"], "namespaces": ["orders"]},
	    {"name": "trap", "groups": ["trap"], "namespaces": ["all"]},
	    {"name": "wide", "groups": ["wide"], "namespaces": ["u*"]}
	  ],
	  "otherNamespaces": %q
	}`, others)
}

// get requests target as a user in groups, or signed out when groups is nil.
func get(h http.Handler, target string, groups []string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodGet, target, nil)
	if groups != nil {
		r.Header.Set("Test-User", "someone")
		for _, g := range groups {
			r.Header.Add("Test-Group", g)
		}
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return rec
}

var (
	admin   = []string{"platform"}
	oneTeam = []string{"payments"}
	twoTeam = []string{"payments", "orders"}
	noTeam  = []string{}
)

func TestAccess_EveryRoute(t *testing.T) {
	// Names each user must not find in the route's response. A new route needs
	// an entry here: decide what a limited user may see in it first.
	type hidden struct{ admin, one, two, none []string }
	onlyPayments := []string{"orders", "ledger", "books"}
	onlyTwo := []string{"ledger", "books"}
	nothing := append([]string{"payments", "web", "card-db"}, onlyPayments...)
	routes := map[string]struct {
		query  string
		hidden hidden
	}{
		"/api/topology":   {"?namespace=all", hidden{nil, onlyPayments, onlyTwo, nothing}},
		"/api/namespaces": {"", hidden{nil, onlyPayments, onlyTwo, nothing}},
		"/api/timeseries": {"", hidden{nil, nothing, nothing, nothing}},
		"/api/sources":    {"", hidden{nil, nothing, nothing, nothing}},
		"/api/protocols":  {"", hidden{nil, nothing, nothing, nothing}},
		"/api/config":     {"", hidden{nil, nothing, nothing, nothing}},
		"/api/me":         {"", hidden{nil, onlyPayments, onlyTwo, nothing}},
	}
	prom, _ := clusterProm(t)
	for path := range api.Routes(testConfig(prom)) {
		if _, ok := routes[path]; !ok {
			t.Errorf("%s has no entry in this table", path)
		}
	}

	app := newApp(t, prom, headerAuth{}, rulesWith("mask"))
	for path, route := range routes {
		sources := []string{""}
		if path == "/api/topology" || path == "/api/timeseries" {
			sources = []string{"beyla", "istio"}
		}
		for _, source := range sources {
			target := path + route.query
			if source != "" {
				target += map[bool]string{true: "?", false: "&"}[route.query == ""] + "source=" + source
			}
			for _, user := range []struct {
				name   string
				groups []string
				hidden []string
			}{
				{"admin", admin, route.hidden.admin}, {"one team", oneTeam, route.hidden.one},
				{"two teams", twoTeam, route.hidden.two}, {"no team", noTeam, route.hidden.none},
			} {
				t.Run(target+" as "+user.name, func(t *testing.T) {
					rec := get(app, target, user.groups)
					if rec.Code != http.StatusOK {
						t.Fatalf("status = %d: %s", rec.Code, rec.Body)
					}
					if got := rec.Header().Get("Cache-Control"); got != "no-store" {
						t.Errorf("Cache-Control = %q, want no-store", got)
					}
					for _, name := range user.hidden {
						if strings.Contains(rec.Body.String(), name) {
							t.Errorf("response names %q: %s", name, rec.Body)
						}
					}
				})
			}
			t.Run(target+" signed out", func(t *testing.T) {
				rec := get(app, target, nil)
				if rec.Code != http.StatusUnauthorized {
					t.Errorf("status = %d, want 401", rec.Code)
				}
				if got := rec.Header().Get("Cache-Control"); got != "no-store" {
					t.Errorf("Cache-Control = %q, want no-store", got)
				}
			})
		}
	}
	if rec := get(app, "/api/not-a-route", nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("an unknown /api/ path = %d signed out, want 401", rec.Code)
	}
	if rec := get(app, "/healthz", nil); rec.Code != http.StatusOK {
		t.Errorf("/healthz = %d signed out, want 200 for the kubelet's probes", rec.Code)
	}
}

func TestAccess_ShowNamesDirectPeersOnly(t *testing.T) {
	prom, _ := clusterProm(t)
	app := newApp(t, prom, headerAuth{}, rulesWith("show"))
	for _, source := range topology.ValidSources {
		body := get(app, "/api/topology?namespace=all&source="+source, oneTeam).Body.String()
		if !strings.Contains(body, "orders/orders-api") {
			t.Errorf("%s: show must name the peer: %s", source, body)
		}
		for _, name := range []string{"ledger", "books"} {
			if strings.Contains(body, name) {
				t.Errorf("%s: response names %q, which payments never talks to: %s", source, name, body)
			}
		}
	}
}

func TestAccess_DeniedNamespaces(t *testing.T) {
	prom, queries := clusterProm(t)
	app := newApp(t, prom, headerAuth{}, rulesWith("mask"))
	var bodies []string
	for _, ns := range []string{"orders", "does-not-exist", "payments,orders", "payments,all", "xpayments-eu", ""} {
		rec := get(app, "/api/topology?namespace="+ns, oneTeam)
		if rec.Code != http.StatusForbidden {
			t.Errorf("namespace=%q: status = %d, want 403", ns, rec.Code)
		}
		bodies = append(bodies, rec.Body.String())
	}
	for _, body := range bodies {
		if body != bodies[0] {
			t.Errorf("a 403 must read the same whatever was asked for: %q and %q", bodies[0], body)
		}
	}
	if got := queries(); len(got) != 0 {
		t.Errorf("a denied request reached prometheus: %q", got)
	}
	if rec := get(app, "/api/topology?namespace=payments-eu", oneTeam); rec.Code != http.StatusOK {
		t.Errorf("payments-eu = %d, want 200 through payments-*", rec.Code)
	}
}

// Every query a limited user causes must carry their namespaces. A Team whose
// namespace is called "all" must not get the unfiltered one, and a user with
// no namespaces must not cause a query matching series without the label.
func TestAccess_QueriesAreScoped(t *testing.T) {
	for _, tc := range []struct {
		name    string
		groups  []string
		matcher string
	}{
		{"one team", oneTeam, `=~"payments|payments-.*"`},
		{"a namespace called all", []string{"trap"}, `=~"all"`},
		// "u*" also matches Istio's "unknown", which is anyone's traffic.
		{"a prefix that matches unknown", []string{"wide"}, `=~"u.*"`},
		{"no team", noTeam, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			prom, queries := clusterProm(t)
			app := newApp(t, prom, headerAuth{}, rulesWith("mask"))
			for _, source := range topology.ValidSources {
				get(app, "/api/topology?namespace=all&source="+source, tc.groups)
				get(app, "/api/timeseries?source="+source, tc.groups)
			}
			got := queries()
			if tc.matcher == "" {
				if len(got) != 0 {
					t.Errorf("want no queries, got %q", got)
				}
				return
			}
			flows := 0
			for _, q := range got {
				if strings.Contains(q, "kube_") {
					continue
				}
				flows++
				// Each rate() needs its own matcher, or it selects everything.
				if rates, scoped := strings.Count(q, "rate("), strings.Count(q, tc.matcher); rates != scoped {
					t.Errorf("%d rate() but %d namespace matchers: %s", rates, scoped, q)
				}
				if tc.groups[0] == "wide" && strings.Contains(q, "istio_") {
					if rates, skipped := strings.Count(q, "rate("), strings.Count(q, `namespace!="unknown"`); rates != skipped {
						t.Errorf("%d rate() but %d leave out unknown: %s", rates, skipped, q)
					}
				}
			}
			if flows != 5 {
				t.Errorf("got %d flow queries, want 5", flows)
			}
		})
	}
}

func decodeGraph(t *testing.T, rec *httptest.ResponseRecorder) topology.Graph {
	t.Helper()
	var g topology.Graph
	if err := json.Unmarshal(rec.Body.Bytes(), &g); err != nil {
		t.Fatalf("decoding %s: %v", rec.Body, err)
	}
	return g
}

func TestAccess_MaskedTotalsAddUp(t *testing.T) {
	prom, _ := clusterProm(t)
	masked := newApp(t, prom, headerAuth{}, rulesWith("mask"))
	shown := newApp(t, prom, headerAuth{}, rulesWith("show"))
	type totals struct{ rate, errors, mtls, rejected float64 }
	sum := func(g topology.Graph) (out totals) {
		for _, e := range g.Edges {
			out.rate += e.Rate
			out.rejected += e.Outcomes["4xx"]
			if e.ErrorRate != nil {
				out.errors += *e.ErrorRate
			}
			switch e.Security {
			case topology.SecurityMutualTLS:
				out.mtls += e.Rate
			case topology.SecurityMixed:
				out.mtls += e.Rate * e.MTLSRatio
			}
		}
		return out
	}
	for source, want := range map[string]totals{"beyla": {rate: 71}, "istio": {rate: 13, errors: 1, mtls: 12, rejected: 4}} {
		target := "/api/topology?namespace=all&source=" + source
		m, s := decodeGraph(t, get(masked, target, oneTeam)), decodeGraph(t, get(shown, target, oneTeam))
		for name, got := range map[string]totals{"masked": sum(m), "shown": sum(s)} {
			if math.Abs(got.rate-want.rate)+math.Abs(got.errors-want.errors)+math.Abs(got.mtls-want.mtls)+math.Abs(got.rejected-want.rejected) > 1e-9 {
				t.Errorf("%s %s totals = %+v, want %+v", source, name, got, want)
			}
		}

		maskedNodes := 0
		for _, n := range m.Nodes {
			if n.Masked {
				maskedNodes++
				if n.ID != topology.MaskedNodeID || n.Namespace != "" || n.OwnerKind != "" {
					t.Errorf("masked node says too much: %+v", n)
				}
			}
		}
		if maskedNodes != 1 {
			t.Errorf("%s: %d masked nodes, want 1", source, maskedNodes)
		}
		for _, e := range m.Edges {
			hidden := e.Source == topology.MaskedNodeID || e.Target == topology.MaskedNodeID
			if hidden != (e.Query == "") {
				t.Errorf("%s: %s -> %s has query %q", source, e.Source, e.Target, e.Query)
			}
		}
	}
}

func TestAccess_OffByDefault(t *testing.T) {
	prom, _ := clusterProm(t)
	open := newApp(t, prom, nil, "")
	rec := get(open, "/api/topology?namespace=all", nil)
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "" {
		t.Errorf("status = %d, Cache-Control = %q; want 200 and none", rec.Code, rec.Header().Get("Cache-Control"))
	}
	if g := decodeGraph(t, rec); len(g.Edges) != 5 {
		t.Errorf("%d edges, want all 5", len(g.Edges))
	}
	if body := rec.Body.String(); strings.Contains(body, "masked") {
		t.Errorf("response has a masked field: %s", body)
	}

	// Sign-in on its own limits nobody.
	signIn := newApp(t, prom, headerAuth{}, "")
	if g := decodeGraph(t, get(signIn, "/api/topology?namespace=all", noTeam)); len(g.Edges) != 5 {
		t.Errorf("with sign-in only: %d edges, want all 5", len(g.Edges))
	}

	for _, tc := range []struct {
		app    http.Handler
		groups []string
		want   string
	}{
		{open, nil, `{"mode":"none","user":"","limited":false,"hasNamespaces":true,"teams":[]}`},
		{signIn, noTeam, `{"mode":"test","user":"someone","limited":false,"hasNamespaces":true,"teams":[]}`},
		{newApp(t, prom, headerAuth{}, rulesWith("mask")), twoTeam, `{"mode":"test","user":"someone","limited":true,"hasNamespaces":true,"teams":["payments","orders"]}`},
	} {
		if got := strings.TrimSpace(get(tc.app, "/api/me", tc.groups).Body.String()); got != tc.want {
			t.Errorf("/api/me = %s, want %s", got, tc.want)
		}
	}
}

func TestAccess_MaskedNodeIsNotLookedUp(t *testing.T) {
	prom, queries := clusterProm(t)
	get(newApp(t, prom, headerAuth{}, rulesWith("mask")), "/api/topology?namespace=all&source=istio", oneTeam)
	lookups := 0
	for _, q := range queries() {
		if strings.Contains(q, "kube_pod_owner") {
			lookups++
			if !strings.Contains(q, `namespace=~"payments"`) {
				t.Errorf("owner kinds looked up beyond payments: %s", q)
			}
		}
	}
	if lookups != 1 {
		t.Errorf("%d owner-kind lookups, want 1", lookups)
	}
}

func TestAccess_ProxyMode(t *testing.T) {
	prom, _ := clusterProm(t)
	auth, err := access.NewAuthenticator(access.ModeProxy, access.ProxyConfig{
		TrustedProxies: []string{"10.0.0.5/32"},
		UserHeader:     access.DefaultUserHeader,
		EmailHeader:    access.DefaultEmailHeader,
		GroupsHeader:   access.DefaultGroupsHeader,
	}, access.OIDCConfig{})
	if err != nil {
		t.Fatal(err)
	}
	send := func(h http.Handler, target, addr, groups string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, target, nil)
		r.RemoteAddr = addr
		r.Header.Set("X-Forwarded-User", "7f3a")
		r.Header.Set("X-Forwarded-Email", "ana@example.com")
		r.Header.Set("X-Forwarded-Groups", groups)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}
	app := newApp(t, prom, auth, rulesWith("mask"))
	const proxy, other = "10.0.0.5:4000", "10.0.0.6:4000"

	want := `{"mode":"test","user":"ana@example.com","limited":true,"hasNamespaces":true,"teams":["payments"]}`
	if got := strings.TrimSpace(send(app, "/api/me", proxy, "everyone,payments").Body.String()); got != want {
		t.Errorf("/api/me = %s, want %s", got, want)
	}
	if rec := send(app, "/api/topology?namespace=orders", proxy, "everyone,payments"); rec.Code != http.StatusForbidden {
		t.Errorf("another team's namespace = %d, want 403", rec.Code)
	}
	if g := decodeGraph(t, send(app, "/api/topology?namespace=all", proxy, "platform")); len(g.Edges) != 5 {
		t.Errorf("admin sees %d edges, want all 5", len(g.Edges))
	}
	rec := send(app, "/api/topology?namespace=all", other, "platform")
	if rec.Code != http.StatusUnauthorized || strings.TrimSpace(rec.Body.String()) != "sign-in required" {
		t.Errorf("forged admin = %d %q, want a plain 401", rec.Code, rec.Body)
	}
	if rec := send(app, "/healthz", other, ""); rec.Code != http.StatusOK {
		t.Errorf("/healthz = %d, want 200 for the kubelet's probes", rec.Code)
	}

	// With sign-in off the same headers mean nothing.
	open := `{"mode":"none","user":"","limited":false,"hasNamespaces":true,"teams":[]}`
	if got := strings.TrimSpace(send(newApp(t, prom, nil, ""), "/api/me", other, "platform").Body.String()); got != open {
		t.Errorf("/api/me with sign-in off = %s, want %s", got, open)
	}
}

type namelessAuth struct{}

func (namelessAuth) Authenticate(*http.Request) (access.User, error) {
	return access.User{Groups: []string{"platform"}}, nil
}

func TestAccess_UserWithoutANameIsSignedOut(t *testing.T) {
	prom, _ := clusterProm(t)
	if rec := get(newApp(t, prom, namelessAuth{}, rulesWith("mask")), "/api/me", nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", rec.Code)
	}
}

func TestAccess_NoGateShowsNothing(t *testing.T) {
	prom, queries := clusterProm(t)
	rec := get(api.TopologyHandler(prom, topology.DefaultProtocolClasses(), topology.DefaultPortCardinality()), "/api/topology?namespace=all", nil)
	if g := decodeGraph(t, rec); len(g.Nodes)+len(g.Edges)+len(queries()) != 0 {
		t.Errorf("a handler without a gate must show nothing, got %s", rec.Body)
	}
}

// The /auth/ routes exist with auth.mode oidc only. Otherwise the UI answers,
// as it does for any path that isn't there.
func TestAccess_SignInRoutes(t *testing.T) {
	secret := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(secret, []byte("s"), 0o600); err != nil {
		t.Fatal(err)
	}
	oidcAuth, err := access.NewAuthenticator(access.ModeOIDC, access.ProxyConfig{}, access.OIDCConfig{
		IssuerURL: "http://127.0.0.1:1", ClientID: "kubelynx", ClientSecretFile: secret, PublicURL: "http://localhost:8080",
		Scopes: []string{"openid"}, UsernameClaim: "email", SessionLifetime: time.Hour,
	})
	if err != nil {
		t.Fatal(err)
	}
	prom, _ := clusterProm(t)
	ui := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, "the UI") })
	for _, tc := range []struct {
		mode string
		auth access.Authenticator
		want int
	}{
		{access.ModeNone, nil, http.StatusOK},
		{access.ModeProxy, headerAuth{}, http.StatusOK},
		{access.ModeOIDC, oidcAuth, http.StatusBadGateway}, // nothing listens at the issuer
	} {
		gate, err := access.NewGate(tc.mode, tc.auth, nil)
		if err != nil {
			t.Fatal(err)
		}
		app := api.NewHandler(testConfig(prom), gate, ui)
		rec := get(app, "/auth/login", nil)
		if rec.Code != tc.want || (rec.Body.String() == "the UI") != (tc.mode != access.ModeOIDC) {
			t.Errorf("%s: /auth/login = %d %s", tc.mode, rec.Code, rec.Body)
		}
		if tc.mode != access.ModeOIDC && len(rec.Result().Cookies()) != 0 {
			t.Errorf("%s: a cookie is set", tc.mode)
		}
		if rec := get(app, "/healthz", nil); rec.Code != http.StatusOK {
			t.Errorf("%s: /healthz = %d", tc.mode, rec.Code)
		}
	}
}
