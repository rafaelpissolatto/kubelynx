package topology

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"sort"
	"time"

	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"
	"github.com/prometheus/common/model"
)

// Units a timeseries series' values are expressed in. The frontend picks a
// formatter from these, the same way it does from a Flow's Metric.
const (
	TimeseriesUnitBytesPerSecond    = "bytes_per_second"
	TimeseriesUnitRequestsPerSecond = "requests_per_second"
	TimeseriesUnitMilliseconds      = "milliseconds"
)

// istioLatencyMetric is Istio's default request-duration histogram (see
// docs/architecture/telemetry-sources.md). Its buckets are in milliseconds, which is
// what TimeseriesUnitMilliseconds reports.
const istioLatencyMetric = "istio_request_duration_milliseconds"

// TimeseriesPoint is one sample of a range-query series: Unix seconds and a
// value in the series' unit.
type TimeseriesPoint struct {
	Time  float64 `json:"time"`
	Value float64 `json:"value"`
}

// TimeseriesSeries is one chart's worth of data. ID is stable across
// requests (e.g. "bytes", "requests", "latency") so the frontend can key a
// chart off it; Label and Unit describe what to draw.
type TimeseriesSeries struct {
	ID     string            `json:"id"`
	Label  string            `json:"label"`
	Unit   string            `json:"unit"`
	Points []TimeseriesPoint `json:"points"`
}

// Timeseries is the JSON shape served by /api/timeseries: the requested
// window and step, plus only the series the requested source can report.
type Timeseries struct {
	Source string             `json:"source"`
	Range  string             `json:"range"`
	Step   int                `json:"step"`
	Start  float64            `json:"start"`
	End    float64            `json:"end"`
	Series []TimeseriesSeries `json:"series"`
}

// seriesQuery is one chart's PromQL and presentation.
type seriesQuery struct {
	id    string
	label string
	unit  string
	query string
}

// timeseriesQueries returns the charts the given source supports: a total
// byte rate for Beyla, and request rate plus p95 latency for Istio. The
// frontend renders exactly what comes back, so a source never offers a chart
// it can't fill. For a limited filter they sum the Flows with either end in
// it, the ones /api/topology returns; "or" keeps a Flow with both ends in it
// from counting twice.
func timeseriesQueries(source string, filter namespaceFilter) []seriesQuery {
	requests := fmt.Sprintf("rate(%s[%s])", istioRequestsMetric, window)
	latency := fmt.Sprintf("rate(%s_bucket[%s])", istioLatencyMetric, window)
	if !filter.everything {
		requests = istioRequestsQuery(istioRequestsMetric, filter, "")
		latency = istioRequestsQuery(istioLatencyMetric+"_bucket", filter, "")
	}
	if source == SourceIstio {
		return []seriesQuery{
			{
				id:    "requests",
				label: "Requests",
				unit:  TimeseriesUnitRequestsPerSecond,
				query: fmt.Sprintf("sum(%s)", requests),
			},
			{
				id:    "latency",
				label: "p95 latency",
				unit:  TimeseriesUnitMilliseconds,
				query: fmt.Sprintf(`histogram_quantile(0.95, sum by (le) (%s))`, latency),
			},
		}
	}
	return []seriesQuery{{
		id:    "bytes",
		label: "Bytes",
		unit:  TimeseriesUnitBytesPerSecond,
		query: fmt.Sprintf(`sum(%s)`, buildTopologyQuery(filter, ProtocolAll, ProtocolClasses{})),
	}}
}

// BuildTimeseries runs the source's range queries over the trailing window
// and returns one series per chart. Points are Unix seconds and sorted; NaN
// and infinite samples (a histogram quantile over an empty window) are
// dropped rather than encoded, which JSON can't represent. Only traffic
// touching a namespace in scope is counted.
func BuildTimeseries(ctx context.Context, api promv1.API, source string, window, step time.Duration, scope Scope) (Timeseries, error) {
	end := time.Now()
	start := end.Add(-window)
	queryRange := promv1.Range{Start: start, End: end, Step: step}

	ts := Timeseries{
		Source: source,
		Range:  window.String(),
		Step:   int(step.Seconds()),
		Start:  float64(start.Unix()),
		End:    float64(end.Unix()),
	}
	filter := scope.all()
	for _, q := range timeseriesQueries(source, filter) {
		if filter.empty() {
			ts.Series = append(ts.Series, TimeseriesSeries{ID: q.id, Label: q.label, Unit: q.unit, Points: []TimeseriesPoint{}})
			continue
		}
		result, warnings, err := api.QueryRange(ctx, q.query, queryRange)
		if err != nil {
			return Timeseries{}, fmt.Errorf("querying prometheus timeseries %q for source %q: %w", q.id, source, err)
		}
		if len(warnings) > 0 {
			slog.WarnContext(ctx, "prometheus range query returned warnings", "series", q.id, "source", source, "warnings", warnings)
		}

		matrix, ok := result.(model.Matrix)
		if !ok {
			return Timeseries{}, fmt.Errorf("unexpected prometheus result type %T for timeseries %q, source %q", result, q.id, source)
		}

		points := make([]TimeseriesPoint, 0)
		for _, stream := range matrix {
			for _, pair := range stream.Values {
				value := float64(pair.Value)
				if math.IsNaN(value) || math.IsInf(value, 0) {
					continue
				}
				points = append(points, TimeseriesPoint{
					Time:  float64(pair.Timestamp) / 1000,
					Value: value,
				})
			}
		}
		sort.Slice(points, func(i, j int) bool { return points[i].Time < points[j].Time })
		ts.Series = append(ts.Series, TimeseriesSeries{
			ID:     q.id,
			Label:  q.label,
			Unit:   q.unit,
			Points: points,
		})
	}
	return ts, nil
}
