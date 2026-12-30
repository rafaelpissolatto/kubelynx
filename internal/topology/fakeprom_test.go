package topology_test

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	promapi "github.com/prometheus/client_golang/api"
	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"
)

// fakeResponse is one canned Prometheus reply, sent after delay; status 0
// means 200.
type fakeResponse struct {
	status int
	body   string
	delay  time.Duration
}

// fakeProm records every query a fake Prometheus received.
type fakeProm struct {
	mu      sync.Mutex
	queries []string
}

// all returns the queries received so far, oldest first.
func (f *fakeProm) all() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.queries)
}

// matching returns the queries received so far that match accepts.
func (f *fakeProm) matching(match func(string) bool) []string {
	var out []string
	for _, q := range f.all() {
		if match(q) {
			out = append(out, q)
		}
	}
	return out
}

// last returns the latest query, or "" if there was none.
func (f *fakeProm) last() string {
	queries := f.all()
	if len(queries) == 0 {
		return ""
	}
	return queries[len(queries)-1]
}

// newFakeProm starts a fake Prometheus, closed when the test ends, that
// replies to each request with whatever answer returns for it. The query is
// the PromQL text, or "<match[]> <label>" for a label values request. answer
// may run concurrently, and may block until the request's context is done.
func newFakeProm(t *testing.T, answer func(r *http.Request, query string) fakeResponse) (promv1.API, *fakeProm) {
	t.Helper()
	f := &fakeProm{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			t.Errorf("parsing form: %v", err)
			return
		}
		query := r.FormValue("query")
		if label, ok := strings.CutPrefix(r.URL.Path, "/api/v1/label/"); ok {
			query = r.Form.Get("match[]") + " " + strings.TrimSuffix(label, "/values")
		}
		f.mu.Lock()
		f.queries = append(f.queries, query)
		f.mu.Unlock()

		resp := answer(r, query)
		if resp.delay > 0 {
			select {
			case <-time.After(resp.delay):
			case <-r.Context().Done():
			}
		}
		if r.Context().Err() != nil {
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if resp.status != 0 {
			w.WriteHeader(resp.status)
		}
		// A failed write means the client went away, which its caller sees.
		_, _ = w.Write([]byte(resp.body))
	}))
	t.Cleanup(srv.Close)

	client, err := promapi.NewClient(promapi.Config{Address: srv.URL})
	if err != nil {
		t.Fatalf("creating prometheus client: %v", err)
	}
	return promv1.NewAPI(client), f
}
