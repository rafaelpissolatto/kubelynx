package topology

import (
	"context"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"
	"github.com/prometheus/common/model"
)

const metricName = "beyla_network_flow_bytes_total"

// window is the rolling rate() interval BuildTopology queries over.
const window = "1m"

// AllNamespaces is the BuildTopology namespaces value that requests every
// namespace observed, rather than filtering to a set.
const AllNamespaces = "all"

// IsAllNamespaces reports whether namespaces is the [AllNamespaces]
// sentinel value, rather than a set of specific namespaces.
func IsAllNamespaces(namespaces []string) bool {
	return len(namespaces) == 1 && namespaces[0] == AllNamespaces
}

// edgeKey identifies one logical edge: Beyla captures the same connection at
// multiple points (once per node's DaemonSet pod, and separately pre/post
// NAT for Service traffic), so several series can describe the same edge —
// those get summed into one Flow rather than rendered as duplicates.
type edgeKey struct {
	source, target, protocol, port string
}

// BuildTopology queries Prometheus for the selected source's series (rate
// over a rolling 1m window) touching any of namespaces — as either endpoint
// — and assembles them into a Graph of Workload nodes and Flow edges. A
// series missing non-identity attributes (protocol, port, ...) still
// produces an edge, just without the missing label. protocol scopes the
// query to one of ValidProtocols (classes governs how ProtocolHTTP and
// ProtocolGRPC are recognized for a source that classifies by port; see
// ProtocolClasses) — ProtocolAll applies no protocol scoping. cardinality
// bounds per-port detail: ports outside it are folded into a single
// MultiplePorts edge per (source, target, protocol) pair instead of one
// edge per port (see PortCardinality and boundedPort) — this keeps
// ephemeral/dynamic ports from exploding the returned edge count. source
// selects which querySource (see sourceFor) builds the query and maps
// samples — "" is treated as SourceBeyla (see SourceBeyla's doc comment).
// Callers enforce IsValidProtocol and IsValidSource
// themselves (see internal/api); BuildTopology does not reject an oversized
// namespaces slice or an invalid protocol/source on its own.
//
// scope limits what is returned: a namespace outside it is
// ErrNamespaceNotAllowed, AllNamespaces means every namespace in it, and the
// far end of a Flow that leaves it is masked unless the scope shows others.
func BuildTopology(ctx context.Context, api promv1.API, namespaces []string, protocol string, classes ProtocolClasses, cardinality PortCardinality, source string, scope Scope) (Graph, error) {
	filter, err := scope.filter(namespaces)
	if err != nil {
		return Graph{}, err
	}
	if filter.empty() {
		return Graph{Nodes: []Workload{}, Edges: []Flow{}}, nil
	}

	qs := sourceFor(source)
	query := qs.buildQuery(filter, protocol, classes)

	result, warnings, err := api.Query(ctx, query, time.Now())
	if err != nil {
		return Graph{}, fmt.Errorf("querying prometheus for namespaces %v, protocol %q, source %q: %w", namespaces, protocol, source, err)
	}
	if len(warnings) > 0 {
		slog.WarnContext(ctx, "prometheus query returned warnings", "namespaces", namespaces, "warnings", warnings)
	}

	vector, ok := result.(model.Vector)
	if !ok {
		return Graph{}, fmt.Errorf("unexpected prometheus result type %T for namespaces %v, protocol %q, source %q", result, namespaces, protocol, source)
	}

	nodes := map[string]Workload{}
	edgeOrder := []edgeKey{}
	edgeValues := map[edgeKey]float64{}
	edgeMetric := map[edgeKey]string{}
	// edgePolicyRates sums each edge's rate per connection security policy.
	// An edge gets an entry only from samples whose source reported a
	// policy (security != ""), so a Beyla edge never has one.
	edgePolicyRates := map[edgeKey]map[string]float64{}
	edgeOutcomes := map[edgeKey]map[string]float64{}
	// edgeServices lists the Services whose rejected requests an edge
	// counts (issue #130), so its drill-down query covers them too.
	edgeServices := map[edgeKey][]serviceRef{}

	add := func(m mappedSample, value float64) {
		// Masking comes before aggregation, so masked Flows add up.
		var visible bool
		if m.src, m.dst, visible = scope.apply(m.src, m.dst); !visible {
			return
		}
		mergeWorkload(nodes, m.src)
		mergeWorkload(nodes, m.dst)

		key := edgeKey{
			source:   m.src.ID,
			target:   m.dst.ID,
			protocol: m.protocol,
			port:     boundedPort(m.protocol, m.port, cardinality),
		}
		if _, seen := edgeValues[key]; !seen {
			edgeOrder = append(edgeOrder, key)
		}
		edgeValues[key] += value
		edgeMetric[key] = m.metricKind
		addRate(edgePolicyRates, key, m.security, value)
		addRate(edgeOutcomes, key, m.outcome, value)
		if m.dstService != nil && !slices.Contains(edgeServices[key], *m.dstService) {
			edgeServices[key] = append(edgeServices[key], *m.dstService)
		}
	}

	// Samples naming only the destination Service wait until every
	// Service they name is resolved to Workloads (issue #130).
	type pendingSample struct {
		m     mappedSample
		value float64
	}
	var pending []pendingSample
	for _, sample := range vector {
		m, ok := qs.mapSample(sample.Metric)
		if !ok {
			// Without both endpoints' identity there's no edge to draw.
			continue
		}
		if m.dstService != nil {
			pending = append(pending, pendingSample{m, float64(sample.Value)})
			continue
		}
		add(m, float64(sample.Value))
	}

	if len(pending) > 0 {
		var services []serviceRef
		seen := map[serviceRef]struct{}{}
		for _, p := range pending {
			if _, ok := seen[*p.m.dstService]; !ok {
				seen[*p.m.dstService] = struct{}{}
				services = append(services, *p.m.dstService)
			}
		}
		backends := qs.resolveServices(ctx, api, services)
		for _, p := range pending {
			workloads := backends[*p.m.dstService]
			// Split evenly: which backend a rejected request was meant
			// for isn't observed (ADR 0002 amendment, issue #130).
			share := p.value / float64(len(workloads))
			for _, w := range workloads {
				m := p.m
				m.dst = w
				add(m, share)
			}
		}
	}

	qs.enrichNodes(ctx, api, nodes)

	nodeList := make([]Workload, 0, len(nodes))
	for _, n := range nodes {
		nodeList = append(nodeList, n)
	}
	sort.Slice(nodeList, func(i, j int) bool { return nodeList[i].ID < nodeList[j].ID })

	edges := make([]Flow, 0, len(edgeOrder))
	for _, key := range edgeOrder {
		var query string
		if src, dst := nodes[key.source], nodes[key.target]; !src.Masked && !dst.Masked {
			query = qs.edgeQuery(src, dst, key.protocol, key.port, cardinality, edgeServices[key])
		}
		security, mtlsRatio := edgeSecurity(edgePolicyRates[key])
		edges = append(edges, Flow{
			Source:    key.source,
			Target:    key.target,
			Protocol:  key.protocol,
			Port:      key.port,
			Rate:      edgeValues[key],
			Metric:    edgeMetric[key],
			Query:     query,
			Security:  security,
			MTLSRatio: mtlsRatio,
			ErrorRate: errorRate(edgeOutcomes[key]),
			Outcomes:  edgeOutcomes[key],
		})
	}
	sort.Slice(edges, func(i, j int) bool {
		if edges[i].Source != edges[j].Source {
			return edges[i].Source < edges[j].Source
		}
		return edges[i].Target < edges[j].Target
	})

	return Graph{Nodes: nodeList, Edges: edges}, nil
}

// addRate adds value to rates[key][class]; an empty class adds nothing.
func addRate(rates map[edgeKey]map[string]float64, key edgeKey, class string, value float64) {
	if class == "" {
		return
	}
	if rates[key] == nil {
		rates[key] = map[string]float64{}
	}
	rates[key][class] += value
}

// errorRate sums an edge's error outcomes, or nil when it has none.
func errorRate(outcomes map[string]float64) *float64 {
	if outcomes == nil {
		return nil
	}
	var sum float64
	for class, rate := range outcomes {
		if isErrorOutcome(class) {
			sum += rate
		}
	}
	return &sum
}

// edgeSecurity derives one edge's Flow.Security and Flow.MTLSRatio from its
// rate summed per connection security policy (ADR 0002, issue #90). nil or
// empty policyRates means the source doesn't observe connection security
// (Beyla), and yields ("", 0) so the fields are omitted from JSON. Otherwise
// only SecurityMutualTLS and SecurityNone rates above zero count —
// "unknown", any other value, and zero rates count toward neither side:
//
//   - mutual_tls > 0 only: SecurityMutualTLS
//   - none > 0 only: SecurityNone
//   - both > 0: SecurityMixed, mtlsRatio = mutual_tls / (mutual_tls + none)
//   - neither: SecurityUnknown
func edgeSecurity(policyRates map[string]float64) (security string, mtlsRatio float64) {
	if len(policyRates) == 0 {
		return "", 0
	}
	mtls := policyRates[SecurityMutualTLS]
	plain := policyRates[SecurityNone]
	switch {
	case mtls > 0 && plain > 0:
		return SecurityMixed, mtls / (mtls + plain)
	case mtls > 0:
		return SecurityMutualTLS, 0
	case plain > 0:
		return SecurityNone, 0
	default:
		return SecurityUnknown, 0
	}
}

// beylaSource is the querySource implementation for SourceBeyla, wrapping
// the Beyla-specific query construction and label mapping below with zero
// behavior change from before BuildTopology was generalized to multiple
// sources (see ADR 0002).
type beylaSource struct{}

func (beylaSource) buildQuery(filter namespaceFilter, protocol string, classes ProtocolClasses) string {
	return buildTopologyQuery(filter, protocol, classes)
}

// enrichNodes is a no-op: Beyla reports k8s_*_owner_type itself.
func (beylaSource) enrichNodes(context.Context, promv1.API, map[string]Workload) {}

// resolveServices is a no-op: Beyla resolves Service traffic to workloads
// itself and never sets mappedSample.dstService.
func (beylaSource) resolveServices(context.Context, promv1.API, []serviceRef) map[serviceRef][]Workload {
	return nil
}

// mapSample leaves security and outcome "": Beyla reports neither.
func (beylaSource) mapSample(metric model.Metric) (mappedSample, bool) {
	srcName := string(metric["k8s_src_owner_name"])
	srcNS := string(metric["k8s_src_namespace"])
	dstName := string(metric["k8s_dst_owner_name"])
	dstNS := string(metric["k8s_dst_namespace"])

	if srcName == "" || srcNS == "" || dstName == "" || dstNS == "" {
		return mappedSample{}, false
	}

	src := Workload{
		ID:        workloadID(srcNS, srcName),
		Name:      srcName,
		Namespace: srcNS,
		OwnerKind: normalizeOwnerKind(string(metric["k8s_src_owner_type"])),
	}
	dst := Workload{
		ID:        workloadID(dstNS, dstName),
		Name:      dstName,
		Namespace: dstNS,
		OwnerKind: normalizeOwnerKind(string(metric["k8s_dst_owner_type"])),
	}
	return mappedSample{
		src:        src,
		dst:        dst,
		protocol:   string(metric["transport"]),
		port:       string(metric["dst_port"]),
		metricKind: MetricBytes,
	}, true
}

func (beylaSource) edgeQuery(src, dst Workload, protocol, port string, cardinality PortCardinality, _ []serviceRef) string {
	return edgeQuery(src, dst, protocol, port, cardinality)
}

// buildTopologyQuery renders the PromQL query for BuildTopology.
// direction!="response" drops the reverse-traffic half of each connection,
// which Beyla reports on a fresh ephemeral dst_port per connection — without
// this a single logical flow explodes into one series per connection
// instead of settling on the server's port. A filter for everything
// omits the namespace matchers entirely; otherwise the query matches a series
// touching any namespace the filter does, once even if both ends match.
// protocol adds the ProtocolClasses-derived scoping from protocolMatcher, or
// nothing for ProtocolAll.
func buildTopologyQuery(filter namespaceFilter, protocol string, classes ProtocolClasses) string {
	protoMatcher := commaSuffixed(protocolMatcher(protocol, classes))

	if filter.everything {
		return fmt.Sprintf(`rate(%s{%sdirection!="response"}[%s])`, metricName, protoMatcher, window)
	}
	pattern := filter.pattern
	return fmt.Sprintf(
		`rate(%s{k8s_src_namespace=~%q,%sdirection!="response"}[%s]) or rate(%s{k8s_dst_namespace=~%q,%sdirection!="response"}[%s])`,
		metricName, pattern, protoMatcher, window, metricName, pattern, protoMatcher, window,
	)
}

// protocolMatcher renders the PromQL matcher fragment (without enclosing
// braces or a trailing comma) that scopes a query to protocol, or "" for
// ProtocolAll — no application-protocol label exists on
// beyla_network_flow_bytes_total, so ProtocolHTTP and ProtocolGRPC are
// approximated via classes' dst_port lists, and ProtocolTCP is transport
// "TCP" traffic on neither list.
func protocolMatcher(protocol string, classes ProtocolClasses) string {
	switch protocol {
	case ProtocolHTTP:
		return fmt.Sprintf(`dst_port=~%q`, portPattern(classes.HTTPPorts))
	case ProtocolGRPC:
		return fmt.Sprintf(`dst_port=~%q`, portPattern(classes.GRPCPorts))
	case ProtocolTCP:
		excluded := portPattern(append(append([]string{}, classes.HTTPPorts...), classes.GRPCPorts...))
		if excluded == "" {
			return `transport="TCP"`
		}
		return fmt.Sprintf(`transport="TCP",dst_port!~%q`, excluded)
	default:
		return ""
	}
}

// portPattern renders ports as a PromQL regex-matcher alternation, escaping
// each value the same way namespaceRegexPattern does for namespaces.
func portPattern(ports []string) string {
	escaped := make([]string, len(ports))
	for i, p := range ports {
		escaped[i] = regexp.QuoteMeta(p)
	}
	return strings.Join(escaped, "|")
}

// commaSuffixed appends a trailing comma to matcher so it can be spliced in
// front of another matcher inside a PromQL selector, or returns "" unchanged.
func commaSuffixed(matcher string) string {
	if matcher == "" {
		return ""
	}
	return matcher + ","
}

// namespaceRegexPattern renders namespaces as a PromQL regex-matcher
// alternation, escaping each name so a namespace containing a regex
// metacharacter can't widen the match beyond an exact namespace name.
func namespaceRegexPattern(namespaces []string) string {
	escaped := make([]string, len(namespaces))
	for i, ns := range namespaces {
		escaped[i] = regexp.QuoteMeta(ns)
	}
	return strings.Join(escaped, "|")
}

// workloadID identifies a Workload by namespace + owner name, matching what
// Beyla's k8s.owner.name + k8s.namespace attributes report.
func workloadID(namespace, name string) string {
	return namespace + "/" + name
}

// mergeWorkload records w in nodes, preferring an existing entry's OwnerKind
// only when w doesn't have one — so one capture point's degraded attributes
// don't blank out a kind another capture point already resolved.
func mergeWorkload(nodes map[string]Workload, w Workload) {
	existing, ok := nodes[w.ID]
	if !ok || existing.OwnerKind == "" {
		nodes[w.ID] = w
		return
	}
	if w.OwnerKind == "" {
		w.OwnerKind = existing.OwnerKind
		nodes[w.ID] = w
	}
}

// normalizeOwnerKind treats Beyla's "Service" owner type as unknown: per
// CONTEXT.md, KubeLynx never labels a graph node "Service" — that value
// shows up on Beyla's pre-NAT capture of Service-fronted traffic, not a
// genuine Workload owner kind.
func normalizeOwnerKind(kind string) string {
	if kind == "Service" {
		return ""
	}
	return kind
}

// edgeQuery renders the PromQL query for one aggregated edge: a sum() over
// every capture point sharing this edge's endpoint identity, protocol, and
// port (owner-kind and instance/pod labels are deliberately excluded, since
// those vary by capture point for what's the same logical edge). For a
// MultiplePorts edge, port narrows to the ports cardinality folded into it
// (via portExclusionMatcher) rather than matching a literal "multiple" port.
func edgeQuery(src, dst Workload, protocol, port string, cardinality PortCardinality) string {
	matchers := []string{
		fmt.Sprintf("k8s_src_owner_name=%s", strconv.Quote(src.Name)),
		fmt.Sprintf("k8s_src_namespace=%s", strconv.Quote(src.Namespace)),
		fmt.Sprintf("k8s_dst_owner_name=%s", strconv.Quote(dst.Name)),
		fmt.Sprintf("k8s_dst_namespace=%s", strconv.Quote(dst.Namespace)),
	}
	if protocol != "" {
		matchers = append(matchers, fmt.Sprintf("transport=%s", strconv.Quote(protocol)))
	}
	switch port {
	case "":
		// No port attribute to scope by (attribute-degraded series).
	case MultiplePorts:
		if m := portExclusionMatcher(protocol, cardinality); m != "" {
			matchers = append(matchers, m)
		}
	default:
		matchers = append(matchers, fmt.Sprintf("dst_port=%s", strconv.Quote(port)))
	}
	return fmt.Sprintf("sum(rate(%s{%s}[%s]))", metricName, strings.Join(matchers, ","), window)
}
