package api

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"time"
)

// configResponse is the JSON shape served by /api/config: backend settings
// the frontend needs but can't know on its own, e.g. the refresh interval
// set through the Helm chart.
type configResponse struct {
	RefreshIntervalMs int64 `json:"refreshIntervalMs"`
	// NamespaceWarnThreshold is how many namespaces from different prefix
	// groups the UI's namespace picker accepts before warning that the
	// graph may render slowly; 0 turns the warning off. UI behavior only:
	// the backend doesn't cap namespace selections.
	NamespaceWarnThreshold int     `json:"namespaceWarnThreshold"`
	ErrorWarnPercent       float64 `json:"errorWarnPercent"`
	ErrorCriticalPercent   float64 `json:"errorCriticalPercent"`
}

// ErrorThresholds are the error percentages at which the UI marks an edge as warning or critical.
type ErrorThresholds struct {
	WarnPercent     float64
	CriticalPercent float64
}

// Validate requires 0 < WarnPercent <= CriticalPercent <= 100.
func (t ErrorThresholds) Validate() error {
	// Written positively so NaN fails too.
	if !(t.WarnPercent > 0 && t.WarnPercent <= t.CriticalPercent && t.CriticalPercent <= 100) {
		return fmt.Errorf("error thresholds must satisfy 0 < warning (%v) <= critical (%v) <= 100", t.WarnPercent, t.CriticalPercent)
	}
	return nil
}

// ConfigHandler serves GET /api/config, returning the UI polling interval
// (--refresh-interval), the namespace-selection warning threshold
// (--namespace-warn-threshold) and the edge error thresholds.
func ConfigHandler(refreshInterval time.Duration, namespaceWarnThreshold int, errorThresholds ErrorThresholds) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		resp := configResponse{
			RefreshIntervalMs:      refreshInterval.Milliseconds(),
			NamespaceWarnThreshold: namespaceWarnThreshold,
			ErrorWarnPercent:       errorThresholds.WarnPercent,
			ErrorCriticalPercent:   errorThresholds.CriticalPercent,
		}
		if err := json.NewEncoder(w).Encode(resp); err != nil {
			slog.ErrorContext(r.Context(), "encoding config response", "error", err)
		}
	}
}
