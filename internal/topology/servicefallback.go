package topology

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"time"

	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"
	"github.com/prometheus/common/model"
)

// serviceLookupTimeout bounds the kube-state-metrics Service lookup, like
// ownerKindTimeout. A var so tests can shorten it.
var serviceLookupTimeout = 3 * time.Second

// serviceRef names a Kubernetes Service. It is only ever used to find the
// Workloads behind it, never as a graph node (CONTEXT.md, issue #130).
type serviceRef struct {
	namespace, name string
}

// resolveServiceWorkloads finds the Workloads behind each Service in
// services, from kube-state-metrics in Prometheus (no Kubernetes API):
//
//	Service endpoints (kube_endpointslice_endpoints: namespace,
//	  endpointslice, targetref_name for a Pod endpoint)
//	→ those pods (kube_pod_info: pod, created_by_kind, created_by_name),
//	  read only for pods some matched slice lists
//	→ the pod's top-level owner: a ReplicaSet's Deployment
//	  (kube_replicaset_owner), or a StatefulSet/DaemonSet directly.
//
// Pods are joined by name, not IP: a finished pod keeps its pod_ip in
// kube_pod_info, and the CNI can hand that IP to a live pod.
// kube-state-metrics exports no EndpointSlice → Service link (the
// kubernetes.io/service-name label needs a labels allowlist), so a slice
// is matched by the name the EndpointSlice controller gives it: the
// Service name, "-", and 5 random characters. Workloads are named like
// Istio's destination_workload (the top-level owner), so a rejected
// request lands on the same edge as resolved ones. Jobs are skipped: Istio
// names a CronJob's pods after the CronJob, not the Job.
//
// It is best-effort: a failed or timed-out query, or no kube-state-metrics
// series, returns no Workloads, and the caller drops those samples. Each
// Service's Workloads are sorted by ID.
func resolveServiceWorkloads(ctx context.Context, api promv1.API, services []serviceRef) map[serviceRef][]Workload {
	if len(services) == 0 {
		return nil
	}
	query := serviceLookupQuery(services)

	ctx, cancel := context.WithTimeout(ctx, serviceLookupTimeout)
	defer cancel()
	result, warnings, err := api.Query(ctx, query, time.Now())
	if err != nil {
		if !errors.Is(err, context.Canceled) {
			slog.WarnContext(ctx, "Service lookup from kube-state-metrics failed; dropping requests with no destination workload", "services", len(services), "error", err)
		}
		return nil
	}
	if len(warnings) > 0 {
		slog.WarnContext(ctx, "Service lookup returned warnings", "services", len(services), "warnings", warnings)
	}
	vector, ok := result.(model.Vector)
	if !ok {
		slog.WarnContext(ctx, "Service lookup returned an unexpected result type; dropping requests with no destination workload", "type", fmt.Sprintf("%T", result))
		return nil
	}

	out := serviceWorkloads(vector, services)
	if len(out) == 0 {
		// Usually no kube-state-metrics, or it was scraped without
		// honor_labels (namespace relabeled to exported_namespace).
		slog.DebugContext(ctx, "Service lookup matched no workload", "services", len(services), "series", len(vector))
	}
	return out
}

// serviceWorkloads joins the lookup's three kinds of series, told apart by
// their labels, into Workloads per Service in services.
func serviceWorkloads(vector model.Vector, services []serviceRef) map[serviceRef][]Workload {
	type podKey struct{ namespace, name string }
	type rsKey struct{ namespace, name string }

	wanted := map[serviceRef]struct{}{}
	for _, ref := range services {
		wanted[ref] = struct{}{}
	}
	endpointPods := map[serviceRef][]string{}
	podOwners := map[podKey]map[string]struct{}{} // pod → its created_by
	rsDeployments := map[rsKey]string{}

	for _, s := range vector {
		m := s.Metric
		ns := string(m["namespace"])
		switch {
		case m["endpointslice"] != "":
			svc, ok := sliceService(string(m["endpointslice"]))
			ref := serviceRef{namespace: ns, name: svc}
			if _, isWanted := wanted[ref]; ok && isWanted && m["targetref_name"] != "" {
				endpointPods[ref] = append(endpointPods[ref], string(m["targetref_name"]))
			}
		case m["created_by_kind"] != "":
			// Resolved to a top-level owner below, once every ReplicaSet
			// owner is known.
			key := podKey{namespace: ns, name: string(m["pod"])}
			if podOwners[key] == nil {
				podOwners[key] = map[string]struct{}{}
			}
			podOwners[key][string(m["created_by_kind"])+"/"+string(m["created_by_name"])] = struct{}{}
		case m["replicaset"] != "":
			if owner := string(m["owner_name"]); ns != "" && owner != "" {
				rsDeployments[rsKey{namespace: ns, name: string(m["replicaset"])}] = owner
			}
		}
	}

	// topOwner maps a pod's created_by to its Workload name, or "" when it
	// isn't one Istio names (a bare pod, a ReplicaSet with no Deployment).
	topOwner := func(ns, createdBy string) string {
		kind, name, _ := strings.Cut(createdBy, "/")
		switch kind {
		case "ReplicaSet":
			return rsDeployments[rsKey{namespace: ns, name: name}]
		case "StatefulSet", "DaemonSet":
			return name
		default:
			return ""
		}
	}

	out := map[serviceRef][]Workload{}
	for _, ref := range services {
		names := map[string]struct{}{}
		for _, pod := range endpointPods[ref] {
			owners := map[string]struct{}{}
			for createdBy := range podOwners[podKey{namespace: ref.namespace, name: pod}] {
				if name := topOwner(ref.namespace, createdBy); name != "" {
					owners[name] = struct{}{}
				}
			}
			// A pod has one owner; two (a pod recreated under the same
			// name, still within Prometheus' staleness window) can't be
			// told apart, so skip it rather than guess.
			if len(owners) == 1 {
				maps.Copy(names, owners)
			}
		}
		if len(names) == 0 {
			continue
		}
		workloads := make([]Workload, 0, len(names))
		for _, name := range slices.Sorted(maps.Keys(names)) {
			workloads = append(workloads, Workload{ID: workloadID(ref.namespace, name), Name: name, Namespace: ref.namespace})
		}
		out[ref] = workloads
	}
	return out
}

// sliceSuffixLen is the length of the random part of a generated
// EndpointSlice name.
const sliceSuffixLen = 5

// sliceService returns the Service an EndpointSlice name was generated
// for: name minus its "-xxxxx" suffix of lowercase letters and digits.
func sliceService(slice string) (string, bool) {
	cut := len(slice) - sliceSuffixLen - 1
	if cut < 1 || slice[cut] != '-' {
		return "", false
	}
	for _, c := range slice[cut+1:] {
		if (c < 'a' || c > 'z') && (c < '0' || c > '9') {
			return "", false
		}
	}
	return slice[:cut], true
}

// serviceLookupQuery renders the lookup for services: three max-by series
// sets unioned with "or" (their label sets never overlap), scoped to the
// Services' namespaces and slice names. kube_pod_info is joined to those
// slices' Pod endpoints, so only the Services' own pods are read, not every
// pod in their namespaces.
func serviceLookupQuery(services []serviceRef) string {
	nsSet := map[string]struct{}{}
	nameSet := map[string]struct{}{}
	for _, s := range services {
		nsSet[s.namespace] = struct{}{}
		nameSet[s.name] = struct{}{}
	}
	ns := namespaceRegexPattern(slices.Sorted(maps.Keys(nsSet)))
	sliceNames := fmt.Sprintf("(%s)-[a-z0-9]{%d}", namespaceRegexPattern(slices.Sorted(maps.Keys(nameSet))), sliceSuffixLen)
	endpoints := fmt.Sprintf(`kube_endpointslice_endpoints{namespace=~%q,endpointslice=~%q,targetref_kind="Pod"}`, ns, sliceNames)
	return fmt.Sprintf(
		`max by (namespace, endpointslice, targetref_name) (%s)`+
			` or max by (namespace, pod, created_by_kind, created_by_name) (kube_pod_info{namespace=~%q,created_by_kind=~"ReplicaSet|StatefulSet|DaemonSet"}`+
			` * on (namespace, pod) group_left () max by (namespace, pod) (label_replace(%s, "pod", "$1", "targetref_name", "(.+)")))`+
			` or max by (namespace, replicaset, owner_name) (kube_replicaset_owner{namespace=~%q,owner_kind="Deployment"})`,
		endpoints, ns, endpoints, ns,
	)
}
