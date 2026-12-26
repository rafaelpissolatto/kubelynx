package topology

import (
	"context"
	"fmt"
	"log/slog"
	"sort"
	"sync"
	"time"

	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"
)

// namespacesTimeout bounds the lookups together, so a hanging Prometheus can't
// hold the request. Longer than ownerKindTimeout: these aren't optional, and
// Beyla's cover the whole retention. A var so tests can shorten it.
var namespacesTimeout = 10 * time.Second

// istioNamespacesLookback is the traffic charts' default range
// (api.DefaultTimeseriesRange): long enough that an idle minute doesn't empty
// the list, short enough to spare Prometheus a search through its whole
// retention and leave out namespaces that left the mesh.
const istioNamespacesLookback = 15 * time.Minute

// namespaceQuery is one Prometheus label_values lookup.
type namespaceQuery struct {
	label string
	match string
	// lookback bounds the search; 0 covers everything Prometheus retains.
	lookback time.Duration
}

// namespaceQueries covers both sources, and both ends of a flow: a namespace
// can appear as only a source or only a destination. Each has a single
// selector, so nothing relies on a Prometheus-compatible API merging several.
// istio_tcp_received_bytes_total is left out: it has the same labels as
// istio_tcp_sent_bytes_total (see istioTCPQuery).
var namespaceQueries = []namespaceQuery{
	{label: "k8s_src_namespace", match: metricName},
	{label: "k8s_dst_namespace", match: metricName},
	{label: istioSrcNSLabel, match: istioRequestsMetric, lookback: istioNamespacesLookback},
	{label: istioDstNSLabel, match: istioRequestsMetric, lookback: istioNamespacesLookback},
	{label: istioSrcNSLabel, match: istioTCPSentMetric, lookback: istioNamespacesLookback},
	{label: istioDstNSLabel, match: istioTCPSentMetric, lookback: istioNamespacesLookback},
	// Requests rejected before a backend was picked, which the graph counts
	// on their Service's Workloads (issue #130).
	{
		label:    istioDstServiceNSLabel,
		match:    fmt.Sprintf(`%s{%s=~"|unknown"}`, istioRequestsMetric, istioDstWorkloadLabel),
		lookback: istioNamespacesLookback,
	},
}

// ListNamespaces returns the sorted, deduplicated set of namespaces observed
// in Beyla's or Istio's metrics, via Prometheus label_values queries — no
// Kubernetes API access. A source without data adds nothing; a failed query
// fails the list, rather than passing off a partial one as complete. Names
// outside scope are left out.
func ListNamespaces(ctx context.Context, api promv1.API, scope Scope) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, namespacesTimeout)
	defer cancel()

	var (
		wg       sync.WaitGroup
		mu       sync.Mutex
		seen     = map[string]struct{}{}
		firstErr error
	)
	for _, q := range namespaceQueries {
		wg.Go(func() {
			names, err := q.run(ctx, api)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				// The first error ends the other lookups, whose own errors
				// then only say they were cancelled.
				if firstErr == nil {
					firstErr = err
					cancel()
				}
				return
			}
			for _, name := range names {
				seen[name] = struct{}{}
			}
		})
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}

	namespaces := make([]string, 0, len(seen))
	for ns := range seen {
		if scope.Allows(ns) {
			namespaces = append(namespaces, ns)
		}
	}
	sort.Strings(namespaces)
	return namespaces, nil
}

// run returns the namespaces one lookup finds, without empty names or Istio's
// "unknown" placeholder.
func (q namespaceQuery) run(ctx context.Context, api promv1.API) ([]string, error) {
	var start time.Time
	if q.lookback > 0 {
		start = time.Now().Add(-q.lookback)
	}
	values, warnings, err := api.LabelValues(ctx, q.label, []string{q.match}, start, time.Time{})
	if err != nil {
		return nil, fmt.Errorf("querying label values for %q of %s: %w", q.label, q.match, err)
	}
	if len(warnings) > 0 {
		slog.WarnContext(ctx, "prometheus label_values query returned warnings", "label", q.label, "match", q.match, "warnings", warnings)
	}
	var names []string
	for _, v := range values {
		// Beyla never writes "unknown", so there it can only be a namespace's
		// real name.
		if v == "" || (q.match != metricName && !isResolvedIstioIdentity(string(v))) {
			continue
		}
		names = append(names, string(v))
	}
	return names, nil
}
