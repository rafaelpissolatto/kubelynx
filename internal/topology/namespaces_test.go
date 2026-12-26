package topology_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	promapi "github.com/prometheus/client_golang/api"
	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"

	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

// newLabelValuesAPI returns a fake Prometheus whose label_values requests
// are answered by handle, which gets each as "<match[]> <label>".
func newLabelValuesAPI(t *testing.T, handle func(w http.ResponseWriter, r *http.Request, query string)) promv1.API {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			t.Errorf("parsing form: %v", err)
		}
		label := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/v1/label/"), "/values")
		w.Header().Set("Content-Type", "application/json")
		handle(w, r, r.Form.Get("match[]")+" "+label)
	}))
	t.Cleanup(srv.Close)

	client, err := promapi.NewClient(promapi.Config{Address: srv.URL})
	if err != nil {
		t.Fatalf("creating prometheus client: %v", err)
	}
	return promv1.NewAPI(client)
}

// newFakeLabelValuesAPI answers from values, keyed as in newLabelValuesAPI.
// Anything else is empty, as Prometheus answers for a metric it doesn't have.
func newFakeLabelValuesAPI(t *testing.T, values map[string][]string) promv1.API {
	t.Helper()
	return newLabelValuesAPI(t, func(w http.ResponseWriter, _ *http.Request, query string) {
		data := values[query]
		if data == nil {
			data = []string{}
		}
		if err := json.NewEncoder(w).Encode(map[string]any{"status": "success", "data": data}); err != nil {
			t.Errorf("encoding response: %v", err)
		}
	})
}

func TestListNamespaces(t *testing.T) {
	beyla := map[string][]string{
		"beyla_network_flow_bytes_total k8s_src_namespace": {"demo-frontend", "shared"},
		"beyla_network_flow_bytes_total k8s_dst_namespace": {"demo-backend", "shared", ""},
	}
	istio := map[string][]string{
		"istio_requests_total source_workload_namespace":            {"mesh-frontend", "shared"},
		"istio_requests_total destination_workload_namespace":       {"mesh-backend", "unknown", ""},
		"istio_tcp_sent_bytes_total source_workload_namespace":      {"mesh-frontend", "ztunnel-src", "unknown"},
		"istio_tcp_sent_bytes_total destination_workload_namespace": {"mesh-backend", "ztunnel-dst"},
		// Only rejected requests name this one (issue #130).
		`istio_requests_total{destination_workload=~"|unknown"} destination_service_namespace`: {"denied", "unknown"},
	}
	both := maps.Clone(beyla)
	maps.Copy(both, istio)

	for _, tc := range []struct {
		name   string
		values map[string][]string
		want   []string
	}{
		{"Beyla only", beyla, []string{"demo-backend", "demo-frontend", "shared"}},
		{"Istio only", istio, []string{"denied", "mesh-backend", "mesh-frontend", "shared", "ztunnel-dst", "ztunnel-src"}},
		{"both", both, []string{
			"demo-backend", "demo-frontend", "denied", "mesh-backend", "mesh-frontend", "shared", "ztunnel-dst", "ztunnel-src",
		}},
		{"neither", nil, []string{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := topology.ListNamespaces(context.Background(), newFakeLabelValuesAPI(t, tc.values), topology.FullScope())
			if err != nil {
				t.Fatalf("ListNamespaces: %v", err)
			}
			// Never nil: the API sends it as a JSON array.
			if got == nil || !slices.Equal(got, tc.want) {
				t.Errorf("namespaces = %#v, want %v", got, tc.want)
			}
		})
	}
}

// Over the whole retention, Istio's lookups would list namespaces that left
// the mesh long ago, and cost more.
func TestListNamespaces_BoundsIstioLookback(t *testing.T) {
	var bounded atomic.Int32
	api := newLabelValuesAPI(t, func(w http.ResponseWriter, r *http.Request, query string) {
		fmt.Fprint(w, `{"status":"success","data":[]}`)
		start := r.Form.Get("start")
		if strings.HasPrefix(query, "beyla_") {
			if start != "" {
				t.Errorf("%s: start = %q, want none", query, start)
			}
			return
		}
		bounded.Add(1)
		seconds, err := strconv.ParseFloat(start, 64)
		if err != nil {
			t.Errorf("%s: start = %q, want a timestamp", query, start)
			return
		}
		if age := time.Since(time.UnixMilli(int64(seconds * 1000))); age < 14*time.Minute || age > 16*time.Minute {
			t.Errorf("%s: start is %v ago, want 15m", query, age)
		}
	})
	if _, err := topology.ListNamespaces(context.Background(), api, topology.FullScope()); err != nil {
		t.Fatalf("ListNamespaces: %v", err)
	}
	if bounded.Load() == 0 {
		t.Error("no Istio lookup was made")
	}
}

// Whichever lookup fails, the list does too: a partial one would pass for
// complete. The error is that lookup's own, not the cancellation of the rest.
func TestListNamespaces_OneLookupFailing(t *testing.T) {
	for _, failing := range []string{
		"beyla_network_flow_bytes_total k8s_src_namespace",
		"beyla_network_flow_bytes_total k8s_dst_namespace",
		"istio_requests_total source_workload_namespace",
		"istio_requests_total destination_workload_namespace",
		"istio_tcp_sent_bytes_total source_workload_namespace",
		"istio_tcp_sent_bytes_total destination_workload_namespace",
		`istio_requests_total{destination_workload=~"|unknown"} destination_service_namespace`,
	} {
		t.Run(failing, func(t *testing.T) {
			api := newLabelValuesAPI(t, func(w http.ResponseWriter, r *http.Request, query string) {
				if query == failing {
					w.WriteHeader(http.StatusInternalServerError)
					fmt.Fprint(w, `{"status":"error","errorType":"internal","error":"boom"}`)
					return
				}
				// The others end only when they are cancelled.
				<-r.Context().Done()
			})
			start := time.Now()
			_, err := topology.ListNamespaces(context.Background(), api, topology.FullScope())
			if err == nil || !strings.Contains(err.Error(), "server error: 500") {
				t.Errorf("err = %v, want the failing lookup's", err)
			}
			if took := time.Since(start); took > 5*time.Second {
				t.Errorf("took %v: the other lookups weren't cancelled", took)
			}
		})
	}
}

func TestListNamespaces_HangingLookupTimesOut(t *testing.T) {
	topology.SetNamespacesTimeout(t, 50*time.Millisecond)
	api := newLabelValuesAPI(t, func(w http.ResponseWriter, r *http.Request, query string) {
		if strings.HasPrefix(query, "istio_tcp_") {
			<-r.Context().Done()
			return
		}
		fmt.Fprint(w, `{"status":"success","data":["demo"]}`)
	})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	got, err := topology.ListNamespaces(ctx, api, topology.FullScope())
	if !errors.Is(err, context.DeadlineExceeded) || ctx.Err() != nil {
		t.Errorf("ListNamespaces = %v, %v; want its own timeout", got, err)
	}
}

// One after another, seven lookups would multiply a slow Prometheus's delay.
func TestListNamespaces_RunsLookupsTogether(t *testing.T) {
	topology.SetNamespacesTimeout(t, 2*time.Second)
	var waiting atomic.Int32
	all := make(chan struct{})
	api := newLabelValuesAPI(t, func(w http.ResponseWriter, r *http.Request, _ string) {
		if waiting.Add(1) == 7 {
			close(all)
		}
		select {
		case <-all:
			fmt.Fprint(w, `{"status":"success","data":["demo"]}`)
		case <-r.Context().Done():
		}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := topology.ListNamespaces(ctx, api, topology.FullScope()); err != nil {
		t.Errorf("ListNamespaces: %v", err)
	}
}

func TestListNamespaces_PrometheusUnreachable(t *testing.T) {
	client, err := promapi.NewClient(promapi.Config{Address: "http://127.0.0.1:1"})
	if err != nil {
		t.Fatalf("creating prometheus client: %v", err)
	}
	api := promv1.NewAPI(client)

	_, err = topology.ListNamespaces(context.Background(), api, topology.FullScope())
	if err == nil {
		t.Fatal("ListNamespaces: want error for unreachable Prometheus, got nil")
	}
}
