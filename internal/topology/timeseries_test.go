package topology_test

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"

	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

// newFakeRangeAPI returns a fake Prometheus whose query_range responses are
// chosen by a substring of the PromQL text.
func newFakeRangeAPI(t *testing.T, bodies map[string]string) (promv1.API, *fakeProm) {
	t.Helper()
	return newFakeProm(t, func(_ *http.Request, query string) fakeResponse {
		for match, body := range bodies {
			if strings.Contains(query, match) {
				return fakeResponse{body: body}
			}
		}
		return fakeResponse{body: `{"status":"success","data":{"resultType":"matrix","result":[]}}`}
	})
}

func matrixBody(values string) string {
	return fmt.Sprintf(`{"status":"success","data":{"resultType":"matrix","result":[{"metric":{},"values":%s}]}}`, values)
}

func TestBuildTimeseries_BeylaReturnsASingleByteSeries(t *testing.T) {
	api, _ := newFakeRangeAPI(t, map[string]string{
		"beyla_network_flow_bytes_total": matrixBody(`[[1700000000,"1024"],[1700000015,"2048"]]`),
	})

	ts, err := topology.BuildTimeseries(context.Background(), api, topology.SourceBeyla, 15*time.Minute, 15*time.Second, topology.FullScope())
	if err != nil {
		t.Fatalf("BuildTimeseries: %v", err)
	}

	if ts.Source != topology.SourceBeyla {
		t.Errorf("Source = %q, want %q", ts.Source, topology.SourceBeyla)
	}
	if got, want := ts.Step, 15; got != want {
		t.Errorf("Step = %d, want %d", got, want)
	}
	if want := 15 * time.Minute; ts.Range != want.String() {
		t.Errorf("Range = %q, want %q", ts.Range, want.String())
	}
	if got := time.Duration(ts.End-ts.Start) * time.Second; got != 15*time.Minute {
		t.Errorf("End-Start = %s, want 15m", got)
	}
	if len(ts.Series) != 1 {
		t.Fatalf("len(Series) = %d, want 1", len(ts.Series))
	}
	series := ts.Series[0]
	if series.ID != "bytes" || series.Unit != topology.TimeseriesUnitBytesPerSecond {
		t.Errorf("series = %+v, want id bytes, unit %s", series, topology.TimeseriesUnitBytesPerSecond)
	}
	want := []topology.TimeseriesPoint{{Time: 1700000000, Value: 1024}, {Time: 1700000015, Value: 2048}}
	if len(series.Points) != len(want) {
		t.Fatalf("points = %+v, want %+v", series.Points, want)
	}
	for i := range want {
		if series.Points[i] != want[i] {
			t.Errorf("point %d = %+v, want %+v", i, series.Points[i], want[i])
		}
	}
}

func TestBuildTimeseries_IstioReturnsRequestsAndLatency(t *testing.T) {
	api, fake := newFakeRangeAPI(t, map[string]string{
		"istio_requests_total":                matrixBody(`[[1700000000,"12.5"]]`),
		"istio_request_duration_milliseconds": matrixBody(`[[1700000000,"42"]]`),
	})

	ts, err := topology.BuildTimeseries(context.Background(), api, topology.SourceIstio, time.Hour, 60*time.Second, topology.FullScope())
	if err != nil {
		t.Fatalf("BuildTimeseries: %v", err)
	}

	if len(ts.Series) != 2 {
		t.Fatalf("len(Series) = %d, want 2", len(ts.Series))
	}
	if ts.Series[0].ID != "requests" || ts.Series[0].Unit != topology.TimeseriesUnitRequestsPerSecond {
		t.Errorf("series[0] = %+v, want id requests", ts.Series[0])
	}
	if ts.Series[1].ID != "latency" || ts.Series[1].Unit != topology.TimeseriesUnitMilliseconds {
		t.Errorf("series[1] = %+v, want id latency", ts.Series[1])
	}

	queries := fake.all()
	joined := strings.Join(queries, "\n")
	for _, want := range []string{"istio_requests_total", "histogram_quantile(0.95", "istio_request_duration_milliseconds_bucket"} {
		if !strings.Contains(joined, want) {
			t.Errorf("queries %q don't mention %q", joined, want)
		}
	}
}

func TestBuildTimeseries_SendsTheSourceQueries(t *testing.T) {
	tests := []struct {
		source string
		want   []string
	}{
		{
			source: topology.SourceBeyla,
			want:   []string{`sum(rate(beyla_network_flow_bytes_total{direction!="response"}[1m]))`},
		},
		{
			source: topology.SourceIstio,
			want: []string{
				`sum(rate(istio_requests_total[1m]))`,
				`histogram_quantile(0.95, sum by (le) (rate(istio_request_duration_milliseconds_bucket[1m])))`,
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.source, func(t *testing.T) {
			api, fake := newFakeRangeAPI(t, nil)

			if _, err := topology.BuildTimeseries(context.Background(), api, tt.source, 15*time.Minute, 15*time.Second, topology.FullScope()); err != nil {
				t.Fatalf("BuildTimeseries: %v", err)
			}
			if got := fake.all(); strings.Join(got, "\n") != strings.Join(tt.want, "\n") {
				t.Errorf("queries = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestBuildTimeseries_DropsNaNPoints(t *testing.T) {
	api, _ := newFakeRangeAPI(t, map[string]string{
		"beyla_network_flow_bytes_total": matrixBody(`[[1700000000,"NaN"],[1700000015,"5"],[1700000030,"+Inf"]]`),
	})

	ts, err := topology.BuildTimeseries(context.Background(), api, topology.SourceBeyla, 15*time.Minute, 15*time.Second, topology.FullScope())
	if err != nil {
		t.Fatalf("BuildTimeseries: %v", err)
	}
	if got := len(ts.Series[0].Points); got != 1 {
		t.Fatalf("len(Points) = %d, want 1 (NaN and +Inf dropped): %+v", got, ts.Series[0].Points)
	}
	if ts.Series[0].Points[0].Value != 5 {
		t.Errorf("point = %+v, want value 5", ts.Series[0].Points[0])
	}
}

func TestBuildTimeseries_ReturnsAnEmptySeriesForAnEmptyResult(t *testing.T) {
	api, _ := newFakeRangeAPI(t, nil)

	ts, err := topology.BuildTimeseries(context.Background(), api, topology.SourceBeyla, 15*time.Minute, 15*time.Second, topology.FullScope())
	if err != nil {
		t.Fatalf("BuildTimeseries: %v", err)
	}
	if len(ts.Series) != 1 {
		t.Fatalf("len(Series) = %d, want 1 (an empty series)", len(ts.Series))
	}
	if ts.Series[0].Points == nil {
		t.Error("Points is nil, want an empty slice so it encodes as []")
	}
	if len(ts.Series[0].Points) != 0 {
		t.Errorf("Points = %+v, want empty", ts.Series[0].Points)
	}
}

func TestBuildTimeseries_PropagatesPrometheusErrors(t *testing.T) {
	api := newFakeAPI(t, `{"status":"error","error":"boom"}`, http.StatusInternalServerError)

	if _, err := topology.BuildTimeseries(context.Background(), api, topology.SourceBeyla, 15*time.Minute, 15*time.Second, topology.FullScope()); err == nil {
		t.Fatal("BuildTimeseries error = nil, want an error")
	}
}
