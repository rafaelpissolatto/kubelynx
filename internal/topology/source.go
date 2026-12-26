package topology

import (
	"context"
	"slices"

	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"
	"github.com/prometheus/common/model"
)

// Source selector values BuildTopology accepts (its source parameter).
// SourceBeyla is the zero-value default — an empty string passed to
// sourceFor is treated as SourceBeyla so no internal caller breaks
// silently if one is missed during a refactor, but every caller should
// pass one of ValidSources explicitly (see ADR 0002).
const (
	SourceBeyla = "beyla"
	SourceIstio = "istio"
)

// ValidSources lists every value BuildTopology's source parameter accepts,
// in the order /api/sources reports them.
var ValidSources = []string{SourceBeyla, SourceIstio}

// IsValidSource reports whether source is one of ValidSources.
func IsValidSource(source string) bool {
	return slices.Contains(ValidSources, source)
}

// querySource is the per-telemetry-source seam BuildTopology selects
// between (see sourceFor). An implementation owns its own PromQL and label
// mapping, but must produce Workloads/Flows in the same Graph shape as
// every other source — BuildTopology's control flow never branches on
// source beyond calling these methods (see ADR 0002).
type querySource interface {
	// buildQuery renders the PromQL query to run for a namespace/protocol
	// scope. classes governs how ProtocolHTTP/ProtocolGRPC are recognized
	// for a source that classifies by port rather than a native label
	// (Beyla); a source with a native application-protocol label (Istio)
	// may ignore it.
	buildQuery(filter namespaceFilter, protocol string, classes ProtocolClasses) string

	// mapSample reads one sample; ok=false means it has no edge identity.
	mapSample(metric model.Metric) (sample mappedSample, ok bool)

	// edgeQuery renders the drill-down PromQL for one aggregated edge
	// (src, dst, protocol, port as BuildTopology computed them).
	// cardinality scopes a MultiplePorts edge to the ports folded into it,
	// for a source with per-port detail (Beyla); a source without ports
	// (Istio) may ignore it. services lists the Services whose rejected
	// requests the edge counts (mappedSample.dstService), so the query can
	// cover those series too; nil for most edges, and always for Beyla.
	edgeQuery(src, dst Workload, protocol, port string, cardinality PortCardinality, services []serviceRef) string

	// enrichNodes fills in Workload details the source's own metrics lack,
	// after every sample is mapped and before nodes are returned. It is
	// best-effort: it must not fail the topology. Beyla: no-op. Istio:
	// owner kinds from kube-state-metrics (fillOwnerKinds, issue #132).
	enrichNodes(ctx context.Context, api promv1.API, nodes map[string]Workload)

	// resolveServices finds the Workloads behind Services that samples
	// named instead of a destination Workload (mappedSample.dstService),
	// before those samples are counted. Best-effort like enrichNodes: a
	// Service it can't resolve is left out, and its samples are dropped.
	// Beyla: no-op (never sets dstService). Istio: kube-state-metrics
	// endpoints (resolveServiceWorkloads, issue #130).
	resolveServices(ctx context.Context, api promv1.API, services []serviceRef) map[serviceRef][]Workload
}

// mappedSample is one result-vector sample as a querySource reads it.
type mappedSample struct {
	src, dst       Workload
	protocol, port string
	metricKind     string
	// security and outcome are "" when the source doesn't report them
	// (Beyla, and TCP for outcome), which leaves the Flow fields unset.
	security string
	outcome  string
	// dstService is set, and dst left empty, when the sample names only
	// the destination Service: BuildTopology counts it on the Workloads
	// behind that Service (see querySource.resolveServices).
	dstService *serviceRef
}

// sourceFor resolves source to its querySource implementation. "" and
// SourceBeyla both resolve to the Beyla seam (see SourceBeyla's doc
// comment); any other unrecognized value also falls back to Beyla rather
// than panicking — callers are expected to reject an invalid source via
// IsValidSource before calling BuildTopology.
func sourceFor(source string) querySource {
	if source == SourceIstio {
		return istioSource{}
	}
	return beylaSource{}
}
