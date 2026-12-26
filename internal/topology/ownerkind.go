package topology

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"time"

	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"
	"github.com/prometheus/common/model"
)

// ownerKindTimeout bounds the kube-state-metrics lookup: the flow data is
// already in hand, so a slow lookup must not hold up /api/topology (the
// server has no WriteTimeout, see cmd/kubelynx). A var so tests can
// shorten it.
var ownerKindTimeout = 3 * time.Second

// fillOwnerKinds sets OwnerKind on every node in nodes that has none, from
// kube-state-metrics series in Prometheus (KubeLynx stays Prometheus-only,
// no Kubernetes API; issue #132). Istio's *_workload label is the top-level
// owner's name, so a node matches an owner on (namespace, owner_name) only;
// the pod label isn't used, because on kube_replicaset_owner it names the
// kube-state-metrics pod:
//
//   - kube_replicaset_owner{owner_kind="Deployment"}: Deployment
//   - kube_pod_owner{owner_kind=~"StatefulSet|DaemonSet|Job"}: that kind
//
// The lookup covers every node's namespace, including peers outside the
// requested filter. A name with more than one kind in a namespace stays
// empty rather than guessing. It is best-effort: without kube-state-metrics,
// if the query fails or exceeds ownerKindTimeout, kinds stay empty and the
// graph is still served.
func fillOwnerKinds(ctx context.Context, api promv1.API, nodes map[string]Workload) {
	seen := map[string]struct{}{}
	for _, n := range nodes {
		if n.OwnerKind == "" && !n.Masked {
			seen[n.Namespace] = struct{}{}
		}
	}
	if len(seen) == 0 {
		return
	}
	namespaces := slices.Sorted(maps.Keys(seen))

	ctx, cancel := context.WithTimeout(ctx, ownerKindTimeout)
	defer cancel()
	result, warnings, err := api.Query(ctx, ownerKindQuery(namespaces), time.Now())
	if err != nil {
		// The client going away isn't a lookup problem worth a warning.
		if !errors.Is(err, context.Canceled) {
			slog.WarnContext(ctx, "owner-kind lookup from kube-state-metrics failed; leaving kinds empty", "namespaces", len(namespaces), "error", err)
		}
		return
	}
	if len(warnings) > 0 {
		slog.WarnContext(ctx, "owner-kind lookup returned warnings", "namespaces", len(namespaces), "warnings", warnings)
	}
	vector, ok := result.(model.Vector)
	if !ok {
		slog.WarnContext(ctx, "owner-kind lookup returned an unexpected result type; leaving kinds empty", "type", fmt.Sprintf("%T", result))
		return
	}

	kinds := ownerKinds(vector)
	matched := 0
	for id, n := range nodes {
		if n.OwnerKind == "" && kinds[id] != "" {
			n.OwnerKind = kinds[id]
			nodes[id] = n
			matched++
		}
	}
	if matched == 0 {
		// Usually no kube-state-metrics, or its namespace label relabeled
		// to exported_namespace (scraped without honor_labels).
		slog.DebugContext(ctx, "owner-kind lookup matched no workload", "namespaces", len(namespaces), "series", len(vector))
	}
}

// ownerKinds reads the lookup's samples into kinds by workload ID. A sample
// missing a label is skipped; an ID seen with two different kinds maps to
// "", and stays "" whatever comes after.
func ownerKinds(vector model.Vector) map[string]string {
	kinds := map[string]string{}
	for _, sample := range vector {
		ns := string(sample.Metric["namespace"])
		name := string(sample.Metric["owner_name"])
		kind := string(sample.Metric["owner_kind"])
		if ns == "" || name == "" || kind == "" {
			continue
		}
		id := workloadID(ns, name)
		if existing, ok := kinds[id]; ok && existing != kind {
			kinds[id] = ""
			continue
		}
		kinds[id] = kind
	}
	return kinds
}

// ownerKindQuery renders the kube-state-metrics lookup for namespaces: one
// (namespace, owner_name, owner_kind) series per top-level owner.
func ownerKindQuery(namespaces []string) string {
	pattern := namespaceRegexPattern(namespaces)
	return fmt.Sprintf(
		`max by (namespace, owner_name, owner_kind) (kube_replicaset_owner{namespace=~%q,owner_kind="Deployment"})`+
			` or max by (namespace, owner_name, owner_kind) (kube_pod_owner{namespace=~%q,owner_kind=~"StatefulSet|DaemonSet|Job"})`,
		pattern, pattern,
	)
}
