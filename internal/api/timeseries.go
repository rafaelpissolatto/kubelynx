package api

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"

	"github.com/rafaelpissolatto/kubelynx/internal/access"
	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

// Timeseries window bounds. The default matches the UI's chart window; the
// bounds keep a hand-edited ?range= from asking Prometheus for an unbounded
// range query.
const (
	DefaultTimeseriesRange = 15 * time.Minute
	MinTimeseriesRange     = 5 * time.Minute
	MaxTimeseriesRange     = time.Hour
)

// The range query step follows the backend's refresh interval: one sample
// per UI refresh, bounded so a very fast or very slow interval still yields
// a usable, modest number of points.
const (
	minTimeseriesStep = 15 * time.Second
	maxTimeseriesStep = 60 * time.Second
)

// TimeseriesHandler serves GET /api/timeseries?source=<s>&range=<duration>,
// returning the trailing window's traffic history for the requested source:
// a total byte rate for Beyla, request rate and p95 latency for Istio. It is
// additive to /api/topology — the same source selector and the same PromQL
// window, aggregated over every namespace the user may see. source defaults to
// topology.SourceBeyla and must otherwise be one of topology.ValidSources;
// range defaults to DefaultTimeseriesRange (15m) and must be between
// MinTimeseriesRange and MaxTimeseriesRange. step is derived from
// refreshInterval so the charts advance at the same cadence as the graph.
func TimeseriesHandler(prom promv1.API, refreshInterval time.Duration) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		source := parseSource(r.URL.Query().Get("source"))
		if !topology.IsValidSource(source) {
			http.Error(w, fmt.Sprintf("invalid source %q (valid: %s)", source, strings.Join(topology.ValidSources, ", ")), http.StatusBadRequest)
			return
		}

		window, err := parseTimeseriesRange(r.URL.Query().Get("range"))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}

		timeseries, err := topology.BuildTimeseries(r.Context(), prom, source, window, timeseriesStep(refreshInterval), access.FromContext(r.Context()).Scope)
		if err != nil {
			slog.ErrorContext(r.Context(), "building timeseries", "source", source, "range", window, "error", err)
			http.Error(w, "failed to query prometheus", http.StatusBadGateway)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(timeseries); err != nil {
			slog.ErrorContext(r.Context(), "encoding timeseries response", "error", err)
		}
	}
}

// parseTimeseriesRange accepts a Go duration string (e.g. "15m", "1h") and
// rejects values outside the supported window rather than silently clamping,
// so a typo is visible instead of producing a surprising chart.
func parseTimeseriesRange(raw string) (time.Duration, error) {
	if raw == "" {
		return DefaultTimeseriesRange, nil
	}
	window, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("invalid range %q: %v", raw, err)
	}
	if window < MinTimeseriesRange || window > MaxTimeseriesRange {
		return 0, fmt.Errorf(
			"invalid range %q (valid: %s to %s)",
			raw, MinTimeseriesRange, MaxTimeseriesRange,
		)
	}
	return window, nil
}

// timeseriesStep clamps the refresh interval to a sane range-query step.
func timeseriesStep(refreshInterval time.Duration) time.Duration {
	switch {
	case refreshInterval < minTimeseriesStep:
		return minTimeseriesStep
	case refreshInterval > maxTimeseriesStep:
		return maxTimeseriesStep
	default:
		return refreshInterval
	}
}
