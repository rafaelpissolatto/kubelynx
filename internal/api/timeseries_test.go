package api_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	promapi "github.com/prometheus/client_golang/api"
	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"

	"github.com/rafaelpissolatto/kubelynx/internal/api"
	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

const timeseriesMatrixBody = `{
  "status": "success",
  "data": {
    "resultType": "matrix",
    "result": [
      {"metric": {}, "values": [[1700000000,"1024"],[1700000015,"2048"]]}
    ]
  }
}`

func TestTimeseriesHandler_ReturnsBeylaBytesByDefault(t *testing.T) {
	req := httptest.NewRequest("GET", "/api/timeseries", nil)
	rec := httptest.NewRecorder()

	api.TimeseriesHandler(fakePromAPI(t, timeseriesMatrixBody), 15*time.Second)(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body: %s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q, want application/json", ct)
	}

	var got topology.Timeseries
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decoding body: %v", err)
	}
	if got.Source != topology.SourceBeyla {
		t.Errorf("source = %q, want %q", got.Source, topology.SourceBeyla)
	}
	if got.Range != api.DefaultTimeseriesRange.String() {
		t.Errorf("range = %q, want %q", got.Range, api.DefaultTimeseriesRange.String())
	}
	if got.Step != 15 {
		t.Errorf("step = %d, want 15", got.Step)
	}
	if len(got.Series) != 1 || got.Series[0].ID != "bytes" {
		t.Fatalf("series = %+v, want one bytes series", got.Series)
	}
	if len(got.Series[0].Points) != 2 || got.Series[0].Points[0].Value != 1024 {
		t.Errorf("points = %+v, want two parsed points", got.Series[0].Points)
	}
}

func TestTimeseriesHandler_IstioReturnsRequestsAndLatency(t *testing.T) {
	req := httptest.NewRequest("GET", "/api/timeseries?source=istio&range=1h", nil)
	rec := httptest.NewRecorder()

	api.TimeseriesHandler(fakePromAPI(t, timeseriesMatrixBody), 60*time.Second)(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body: %s", rec.Code, rec.Body.String())
	}
	var got topology.Timeseries
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decoding body: %v", err)
	}
	if got.Source != topology.SourceIstio {
		t.Errorf("source = %q, want %q", got.Source, topology.SourceIstio)
	}
	if got.Range != time.Hour.String() {
		t.Errorf("range = %q, want %q", got.Range, time.Hour.String())
	}
	if got.Step != 60 {
		t.Errorf("step = %d, want 60", got.Step)
	}
	if len(got.Series) != 2 {
		t.Fatalf("len(series) = %d, want 2", len(got.Series))
	}
	if got.Series[0].ID != "requests" || got.Series[1].ID != "latency" {
		t.Errorf("series ids = %q, %q, want requests, latency", got.Series[0].ID, got.Series[1].ID)
	}
}

func TestTimeseriesHandler_ClampsStepToTheRefreshInterval(t *testing.T) {
	tests := []struct {
		name    string
		refresh time.Duration
		want    int
	}{
		{"too fast", time.Second, 15},
		{"in range", 30 * time.Second, 30},
		{"too slow", 5 * time.Minute, 60},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest("GET", "/api/timeseries", nil)
			rec := httptest.NewRecorder()
			api.TimeseriesHandler(fakePromAPI(t, timeseriesMatrixBody), tt.refresh)(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200; body: %s", rec.Code, rec.Body.String())
			}
			var got topology.Timeseries
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatalf("decoding body: %v", err)
			}
			if got.Step != tt.want {
				t.Errorf("step = %d, want %d", got.Step, tt.want)
			}
		})
	}
}

func TestTimeseriesHandler_RejectsInvalidSource(t *testing.T) {
	req := httptest.NewRequest("GET", "/api/timeseries?source=otel", nil)
	rec := httptest.NewRecorder()

	api.TimeseriesHandler(fakePromAPI(t, timeseriesMatrixBody), 15*time.Second)(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; body: %s", rec.Code, rec.Body.String())
	}
	if body := rec.Body.String(); !strings.Contains(body, `invalid source "otel"`) || !strings.Contains(body, "beyla") || !strings.Contains(body, "istio") {
		t.Errorf("body = %q, want invalid source with the valid values", body)
	}
}

func TestTimeseriesHandler_RejectsInvalidOrOutOfBoundsRange(t *testing.T) {
	tests := []struct {
		name     string
		duration string
	}{
		{"unparseable", "15"},
		{"too short", "1m"},
		{"too long", "2h"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest("GET", "/api/timeseries?range="+tt.duration, nil)
			rec := httptest.NewRecorder()
			api.TimeseriesHandler(fakePromAPI(t, timeseriesMatrixBody), 15*time.Second)(rec, req)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400; body: %s", rec.Code, rec.Body.String())
			}
			if body := rec.Body.String(); !strings.Contains(body, tt.duration) {
				t.Errorf("body = %q, want it to quote %q", body, tt.duration)
			}
		})
	}
}

func TestTimeseriesHandler_Returns502OnPrometheusFailure(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		fmt.Fprint(w, `{"status":"error","error":"boom"}`)
	}))
	t.Cleanup(srv.Close)
	client, err := promapi.NewClient(promapi.Config{Address: srv.URL})
	if err != nil {
		t.Fatalf("creating prometheus client: %v", err)
	}

	req := httptest.NewRequest("GET", "/api/timeseries", nil)
	rec := httptest.NewRecorder()
	api.TimeseriesHandler(promv1.NewAPI(client), 15*time.Second)(rec, req)

	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502; body: %s", rec.Code, rec.Body.String())
	}
}
