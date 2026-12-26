// Package api exposes KubeLynx's HTTP surface.
package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"

	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"

	"github.com/rafaelpissolatto/kubelynx/internal/access"
	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

// DefaultNamespace is used when a request to /api/topology omits ?namespace.
const DefaultNamespace = "default"

// TopologyHandler serves GET /api/topology?namespace=<ns>[,<ns>...]&protocol=<p>&source=<s>,
// returning the topology.Graph JSON shape scoped to the requested
// namespaces, protocol, and telemetry source. There's no cap on how many
// namespaces a request may name (issue #86): topology.AllNamespaces already
// fetches everything, and the UI warns about broad selections instead (see
// --namespace-warn-threshold). protocol defaults to topology.ProtocolAll and must
// otherwise be one of topology.ValidProtocols; classes governs how
// topology.ProtocolHTTP and topology.ProtocolGRPC are recognized (see
// topology.ProtocolClasses). cardinality governs which TCP ports get
// individual edges vs. folding into topology.MultiplePorts (see
// topology.PortCardinality). source defaults to topology.SourceBeyla and
// must otherwise be one of topology.ValidSources. The user's access.Identity
// limits what comes back: "all" means all of theirs, and naming any other
// namespace is a 403.
func TopologyHandler(prom promv1.API, classes topology.ProtocolClasses, cardinality topology.PortCardinality) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		namespaces := parseNamespaces(r.URL.Query().Get("namespace"))

		protocol := parseProtocol(r.URL.Query().Get("protocol"))
		if !topology.IsValidProtocol(protocol) {
			http.Error(w, fmt.Sprintf("invalid protocol %q (valid: %s)", protocol, strings.Join(topology.ValidProtocols, ", ")), http.StatusBadRequest)
			return
		}

		source := parseSource(r.URL.Query().Get("source"))
		if !topology.IsValidSource(source) {
			http.Error(w, fmt.Sprintf("invalid source %q (valid: %s)", source, strings.Join(topology.ValidSources, ", ")), http.StatusBadRequest)
			return
		}

		id := access.FromContext(r.Context())
		graph, err := topology.BuildTopology(r.Context(), prom, namespaces, protocol, classes, cardinality, source, id.Scope)
		if errors.Is(err, topology.ErrNamespaceNotAllowed) {
			slog.WarnContext(r.Context(), "namespace access denied", "user", id.User, "namespaces", namespaces)
			// The same words whether or not the namespace exists.
			http.Error(w, "you don't have access to every namespace in this request", http.StatusForbidden)
			return
		}
		if err != nil {
			slog.ErrorContext(r.Context(), "building topology", "namespaces", namespaces, "protocol", protocol, "source", source, "error", err)
			http.Error(w, "failed to query prometheus", http.StatusBadGateway)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(graph); err != nil {
			slog.ErrorContext(r.Context(), "encoding topology response", "error", err)
		}
	}
}

// parseNamespaces splits ?namespace= on commas, trimming whitespace and
// dropping empty segments, defaulting to DefaultNamespace when the
// parameter is absent or empty.
func parseNamespaces(raw string) []string {
	if raw == "" {
		return []string{DefaultNamespace}
	}

	var namespaces []string
	for part := range strings.SplitSeq(raw, ",") {
		if part = strings.TrimSpace(part); part != "" {
			namespaces = append(namespaces, part)
		}
	}
	if len(namespaces) == 0 {
		return []string{DefaultNamespace}
	}
	return namespaces
}

// parseProtocol defaults an absent ?protocol= to topology.ProtocolAll,
// leaving validation of the result to the caller (topology.IsValidProtocol).
func parseProtocol(raw string) string {
	if raw == "" {
		return topology.ProtocolAll
	}
	return raw
}

// parseSource defaults an absent ?source= to topology.SourceBeyla, leaving
// validation of the result to the caller (topology.IsValidSource).
func parseSource(raw string) string {
	if raw == "" {
		return topology.SourceBeyla
	}
	return raw
}
