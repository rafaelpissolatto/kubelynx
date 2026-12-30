package api

import (
	"net/http"
	"time"

	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"

	"github.com/rafaelpissolatto/kubelynx/internal/access"
	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

// Config is what the /api/ handlers need.
type Config struct {
	Prometheus             promv1.API
	ProtocolClasses        topology.ProtocolClasses
	PortCardinality        topology.PortCardinality
	RefreshInterval        time.Duration
	NamespaceWarnThreshold int
	ErrorThresholds        ErrorThresholds
}

// Routes returns every /api/ route by path. Add new ones here, so they end up
// behind the access gate and access_test.go asks who may see what.
func Routes(c Config) map[string]http.Handler {
	return map[string]http.Handler{
		"/api/topology":   TopologyHandler(c.Prometheus, c.ProtocolClasses, c.PortCardinality),
		"/api/namespaces": NamespacesHandler(c.Prometheus),
		"/api/protocols":  ProtocolsHandler(),
		"/api/sources":    SourcesHandler(c.Prometheus),
		"/api/timeseries": TimeseriesHandler(c.Prometheus, c.RefreshInterval),
		"/api/config":     ConfigHandler(c.RefreshInterval, c.NamespaceWarnThreshold, c.ErrorThresholds),
		"/api/me":         MeHandler(),
	}
}

// NewHandler serves the whole app: the API behind gate, the health check, and
// ui for everything else.
func NewHandler(c Config, gate *access.Gate, ui http.Handler) http.Handler {
	routes := http.NewServeMux()
	for path, handler := range Routes(c) {
		routes.Handle(path, handler)
	}
	routes.Handle("/", ui) // answers unknown /api/ paths, with a 404

	mux := http.NewServeMux()
	// The whole subtree goes through the gate, not each route.
	mux.Handle("/api/", gate.Wrap(routes))
	if signIn := gate.SignInHandler(); signIn != nil {
		mux.Handle("/auth/", signIn)
	}
	// Liveness/readiness only: deliberately doesn't touch Prometheus, whose
	// outages the UI already reports rather than restarting the pod over.
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("ok"))
	})
	mux.Handle("/", ui)
	return mux
}
