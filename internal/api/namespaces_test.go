package api_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	promapi "github.com/prometheus/client_golang/api"
	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"

	"github.com/rafaelpissolatto/kubelynx/internal/api"
	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

func TestNamespacesHandler_ReturnsSortedNamespaces(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/v1/label/k8s_src_namespace/values" {
			w.Write([]byte(`{"status":"success","data":["demo-frontend"]}`))
			return
		}
		w.Write([]byte(`{"status":"success","data":["demo-backend"]}`))
	}))
	t.Cleanup(srv.Close)
	client, err := promapi.NewClient(promapi.Config{Address: srv.URL})
	if err != nil {
		t.Fatalf("creating prometheus client: %v", err)
	}
	prom := promv1.NewAPI(client)

	req := httptest.NewRequest(http.MethodGet, "/api/namespaces", nil)
	rec := httptest.NewRecorder()

	api.NamespacesHandler(prom)(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body: %s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q, want application/json", ct)
	}

	var resp struct {
		Namespaces []string `json:"namespaces"`
		All        string   `json:"all"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decoding response: %v", err)
	}
	want := []string{"demo-backend", "demo-frontend"}
	if len(resp.Namespaces) != len(want) {
		t.Fatalf("namespaces = %v, want %v", resp.Namespaces, want)
	}
	for i, ns := range want {
		if resp.Namespaces[i] != ns {
			t.Errorf("namespaces[%d] = %q, want %q", i, resp.Namespaces[i], ns)
		}
	}
	if resp.All != topology.AllNamespaces {
		t.Errorf("All = %q, want %q", resp.All, topology.AllNamespaces)
	}
	// No selection cap any more (issue #86): the UI warns instead.
	if strings.Contains(rec.Body.String(), `"max"`) {
		t.Errorf("response still carries a max cap: %s", rec.Body.String())
	}
}

func TestNamespacesHandler_PrometheusError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		w.Write([]byte(`{"status":"error","errorType":"internal","error":"boom"}`))
	}))
	t.Cleanup(srv.Close)
	client, err := promapi.NewClient(promapi.Config{Address: srv.URL})
	if err != nil {
		t.Fatalf("creating prometheus client: %v", err)
	}
	prom := promv1.NewAPI(client)

	req := httptest.NewRequest(http.MethodGet, "/api/namespaces", nil)
	rec := httptest.NewRecorder()

	api.NamespacesHandler(prom)(rec, req)

	if rec.Code != http.StatusBadGateway {
		t.Errorf("status = %d, want 502", rec.Code)
	}
}

// Issue #145: one source missing is normal, but one source failing isn't, so
// the list is an error rather than half of it.
func TestNamespacesHandler_OneSourceFailing(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasPrefix(r.URL.Path, "/api/v1/label/k8s_") {
			w.Write([]byte(`{"status":"success","data":["demo"]}`))
			return
		}
		w.WriteHeader(http.StatusInternalServerError)
		w.Write([]byte(`{"status":"error","errorType":"internal","error":"boom"}`))
	}))
	t.Cleanup(srv.Close)
	client, err := promapi.NewClient(promapi.Config{Address: srv.URL})
	if err != nil {
		t.Fatalf("creating prometheus client: %v", err)
	}

	rec := httptest.NewRecorder()
	api.NamespacesHandler(promv1.NewAPI(client))(rec, httptest.NewRequest(http.MethodGet, "/api/namespaces", nil))

	if rec.Code != http.StatusBadGateway {
		t.Errorf("status = %d, want 502; body: %s", rec.Code, rec.Body.String())
	}
}
