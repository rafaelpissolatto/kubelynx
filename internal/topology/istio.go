package topology

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"
	"github.com/prometheus/common/model"
)

// Istio's default telemetry (verified against a real ambient-mode mesh —
// ztunnel + waypoint, no sidecars — see docs/architecture/telemetry-sources.md):
// istio_requests_total reports one series
// per HTTP/gRPC request stream, scoped by request_protocol ("http" or
// "grpc"); istio_tcp_sent_bytes_total and istio_tcp_received_bytes_total
// report raw TCP byte counters (request_protocol="tcp" on both). Endpoint
// identity on every one of these metrics lives in source_workload /
// source_workload_namespace / destination_workload /
// destination_workload_namespace; destination_service_name also exists but
// is deliberately not used for node identity, per ADR 0002. None of these
// metrics carries a destination-port label — confirmed against the lab
// cluster's live series, not assumed — so Flow.Port is always "" for
// source=istio.
const (
	istioRequestsMetric    = "istio_requests_total"
	istioTCPSentMetric     = "istio_tcp_sent_bytes_total"
	istioTCPReceivedMetric = "istio_tcp_received_bytes_total"

	istioSrcWorkloadLabel = "source_workload"
	istioSrcNSLabel       = "source_workload_namespace"
	istioDstWorkloadLabel = "destination_workload"
	istioDstNSLabel       = "destination_workload_namespace"
	istioProtocolLabel    = "request_protocol"

	// istioSecurityLabel carries the connection's security policy, read into
	// Flow.Security (issue #90, ADR 0002 amendment). Verified against the
	// ambient lab cluster (ztunnel + one waypoint in mesh-backend):
	//   - istio_requests_total (reporter="waypoint", job istio/istio-waypoint):
	//     "mutual_tls" on mesh-frontend/frontend → mesh-backend/backend.
	//   - istio_tcp_sent/received_bytes_total (job istio/ztunnel, reporter
	//     "source" and "destination"): "mutual_tls" on in-mesh HBONE hops
	//     (frontend → waypoint, waypoint → backend), and "unknown" on every
	//     hop into or out of the mesh (nginx gateway → frontend, loadgen →
	//     gateway, frontend → an unresolved destination).
	// "none" was never observed: in ambient mode ztunnel reports a plaintext
	// hop to or from a non-mesh workload as "unknown", so such an edge shows
	// as SecurityUnknown, not SecurityNone. "none" is still handled because
	// it's Istio's documented value for a plaintext connection (e.g. sidecar
	// mode under PERMISSIVE peer authentication), though no lab traffic
	// produced it.
	// A missing label or any other value is treated as "unknown" (see
	// mapSample).
	istioSecurityLabel = "connection_security_policy"

	// On the ambient lab, only the waypoint reports istio_requests_total
	// (response_code set, grpc_response_status absent without gRPC traffic).
	// ztunnel-only traffic has just istio_tcp_* series, with no response
	// code, so those edges get no outcomes.
	istioResponseCodeLabel = "response_code"
	istioGRPCStatusLabel   = "grpc_response_status"

	// istioProtocolTCP is the request_protocol value istio_tcp_sent_bytes_total
	// and istio_tcp_received_bytes_total both carry, confirmed against the
	// lab cluster — it's what distinguishes a TCP (MetricBytes) sample from
	// an HTTP/gRPC (MetricRequests) one once both are unioned into a single
	// query result.
	istioProtocolTCP = "tcp"
)

// istioSource is the querySource implementation for SourceIstio.
type istioSource struct{}

// enrichNodes resolves owner kinds from kube-state-metrics: Istio's metrics
// have no owner-kind label (see fillOwnerKinds).
func (istioSource) enrichNodes(ctx context.Context, api promv1.API, nodes map[string]Workload) {
	fillOwnerKinds(ctx, api, nodes)
}

// buildQuery renders the PromQL for one BuildTopology call's namespaces/
// protocol scope. protocol routes to only the matching metric family —
// ProtocolHTTP/ProtocolGRPC scope istio_requests_total by its native
// request_protocol label (no port-based heuristic needed, unlike Beyla);
// ProtocolTCP selects only the TCP byte counters; ProtocolAll unions both
// families via "or". classes is accepted for querySource symmetry with
// beylaSource but unused — Istio's request_protocol label makes Beyla's
// port-based ProtocolClasses heuristic unnecessary.
func (istioSource) buildQuery(namespaces []string, protocol string, _ ProtocolClasses) string {
	switch protocol {
	case ProtocolHTTP:
		return istioRequestsQuery(namespaces, "http")
	case ProtocolGRPC:
		return istioRequestsQuery(namespaces, "grpc")
	case ProtocolTCP:
		return istioTCPQuery(namespaces)
	default: // ProtocolAll
		return istioRequestsQuery(namespaces, "") + " or " + istioTCPQuery(namespaces)
	}
}

// istioRequestsQuery renders the rate() query over istio_requests_total,
// scoped to namespaces (src-or-dst match, matching buildTopologyQuery's
// namespace-matching convention) and optionally to one request_protocol
// value ("" applies no request_protocol scoping, for ProtocolAll).
func istioRequestsQuery(namespaces []string, requestProtocol string) string {
	var extra string
	if requestProtocol != "" {
		extra = fmt.Sprintf(`%s=%q`, istioProtocolLabel, requestProtocol)
	}
	return istioMetricQuery(istioRequestsMetric, namespaces, extra)
}

// istioTCPQuery renders the summed rate() query over
// istio_tcp_sent_bytes_total + istio_tcp_received_bytes_total (ADR 0002).
// Both metrics carry identical labels per connection (verified against the
// lab cluster), so the "+" vector-matches each sent series to its received
// counterpart.
func istioTCPQuery(namespaces []string) string {
	sent := istioMetricQuery(istioTCPSentMetric, namespaces, "")
	received := istioMetricQuery(istioTCPReceivedMetric, namespaces, "")
	return fmt.Sprintf("(%s) + (%s)", sent, received)
}

// istioMetricQuery renders `rate(metric{...}[1m])`, scoped to namespaces
// (an "or" of source- and destination-namespace matches, omitted entirely
// for AllNamespaces) plus extraMatcher (a bare "label=value" fragment, or
// "" for none).
func istioMetricQuery(metricName string, namespaces []string, extraMatcher string) string {
	if IsAllNamespaces(namespaces) {
		return fmt.Sprintf(`rate(%s{%s}[%s])`, metricName, extraMatcher, window)
	}
	pattern := namespaceRegexPattern(namespaces)
	extra := commaSuffixed(extraMatcher)
	return fmt.Sprintf(
		`rate(%s{%s=~%q,%s}[%s]) or rate(%s{%s=~%q,%s}[%s])`,
		metricName, istioSrcNSLabel, pattern, extra, window,
		metricName, istioDstNSLabel, pattern, extra, window,
	)
}

// mapSample maps one istio_requests_total or istio_tcp_*_bytes_total
// sample to its two Workload endpoints and flow-shape data. ok=false for a
// sample missing or carrying "unknown" for any endpoint-identity label —
// "unknown" is Istio's own placeholder for an endpoint ztunnel/the waypoint
// couldn't resolve (observed on the lab cluster for traffic leaving the
// mesh), not a real Workload, so it's treated the same as Beyla's "missing
// attribute" case: no edge drawn. security is the sample's
// connection_security_policy, normalised to SecurityUnknown when the label
// is missing or carries any value other than mutual_tls/none — never "",
// since Istio does observe connection security (see edgeSecurity).
func (istioSource) mapSample(metric model.Metric) (mappedSample, bool) {
	srcName := string(metric[istioSrcWorkloadLabel])
	srcNS := string(metric[istioSrcNSLabel])
	dstName := string(metric[istioDstWorkloadLabel])
	dstNS := string(metric[istioDstNSLabel])

	if !isResolvedIstioIdentity(srcName) || !isResolvedIstioIdentity(srcNS) ||
		!isResolvedIstioIdentity(dstName) || !isResolvedIstioIdentity(dstNS) {
		return mappedSample{}, false
	}

	// No destination-port label exists on these metrics (verified on the
	// lab mesh; docs/architecture/telemetry-sources.md).
	m := mappedSample{
		src:        Workload{ID: workloadID(srcNS, srcName), Name: srcName, Namespace: srcNS},
		dst:        Workload{ID: workloadID(dstNS, dstName), Name: dstName, Namespace: dstNS},
		protocol:   string(metric[istioProtocolLabel]),
		metricKind: MetricRequests,
		security:   string(metric[istioSecurityLabel]),
	}
	if m.protocol == istioProtocolTCP {
		m.metricKind = MetricBytes
	} else {
		m.outcome = outcomeClass(string(metric[istioResponseCodeLabel]), string(metric[istioGRPCStatusLabel]))
	}
	if m.security != SecurityMutualTLS && m.security != SecurityNone {
		m.security = SecurityUnknown
	}
	return m, true
}

// outcomeClass classifies a request sample's response, or "" if unknown.
// A non-OK gRPC status wins because gRPC fails inside an HTTP 200; without
// one, gRPC falls back to the HTTP code and under-counts failures.
// response_code "0" means no response at all (e.g. a reset), an error.
// 4xx isn't an error: 404s and 401s are often expected.
func outcomeClass(responseCode, grpcStatus string) string {
	if grpcStatus != "" && grpcStatus != "0" {
		return OutcomeGRPCError
	}
	if responseCode == "0" {
		return OutcomeNoResponse
	}
	code, err := strconv.Atoi(responseCode)
	if err != nil || code < 100 || code > 599 {
		return ""
	}
	return []string{Outcome1xx, Outcome2xx, Outcome3xx, Outcome4xx, Outcome5xx}[code/100-1]
}

// isResolvedIstioIdentity reports whether v is a usable workload/namespace
// identity value — neither missing nor Istio's literal "unknown" sentinel.
func isResolvedIstioIdentity(v string) bool {
	return v != "" && v != "unknown"
}

// edgeQuery renders the drill-down PromQL for one aggregated Istio edge.
// cardinality is accepted for querySource symmetry with beylaSource but
// unused — Istio flows never carry a port (see mapSample), so there's
// nothing for port-cardinality folding to bound.
func (istioSource) edgeQuery(src, dst Workload, protocol, port string, _ PortCardinality) string {
	matchers := []string{
		fmt.Sprintf("%s=%s", istioSrcWorkloadLabel, strconv.Quote(src.Name)),
		fmt.Sprintf("%s=%s", istioSrcNSLabel, strconv.Quote(src.Namespace)),
		fmt.Sprintf("%s=%s", istioDstWorkloadLabel, strconv.Quote(dst.Name)),
		fmt.Sprintf("%s=%s", istioDstNSLabel, strconv.Quote(dst.Namespace)),
	}
	joined := strings.Join(matchers, ",")

	if protocol == istioProtocolTCP {
		return fmt.Sprintf(
			"sum(rate(%s{%s}[%s]) + rate(%s{%s}[%s]))",
			istioTCPSentMetric, joined, window, istioTCPReceivedMetric, joined, window,
		)
	}
	if protocol != "" {
		matchers = append(matchers, fmt.Sprintf("%s=%s", istioProtocolLabel, strconv.Quote(protocol)))
		joined = strings.Join(matchers, ",")
	}
	return fmt.Sprintf("sum(rate(%s{%s}[%s]))", istioRequestsMetric, joined, window)
}
