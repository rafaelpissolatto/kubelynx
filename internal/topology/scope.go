package topology

import (
	"errors"
	"regexp"
	"slices"
	"strings"
)

// Scope is the set of namespaces a user may see (ADR 0007). The zero value
// allows none, so a scope someone forgot to set hides data instead of
// leaking it.
type Scope struct {
	everything bool
	names      []string
	prefixes   []string
	showOthers bool
}

// FullScope allows every namespace: no sign-in, no access rules, or an Admin.
func FullScope() Scope { return Scope{everything: true} }

// LimitedScope allows the namespaces in names and those starting with one of
// prefixes. showOthers keeps the real name of a Workload outside them that a
// visible Flow leads to; otherwise it's masked (see MaskedNodeID).
func LimitedScope(names, prefixes []string, showOthers bool) Scope {
	return Scope{names: slices.Clone(names), prefixes: slices.Clone(prefixes), showOthers: showOthers}
}

// Limited reports whether the scope leaves any namespace out.
func (s Scope) Limited() bool { return !s.everything }

// Empty reports whether the scope allows no namespace at all. A scope that
// isn't empty can still show nothing, if its namespaces have no traffic.
func (s Scope) Empty() bool {
	return !s.everything && len(s.names) == 0 && len(s.prefixes) == 0
}

// Allows reports whether namespace is in the scope.
func (s Scope) Allows(namespace string) bool {
	if s.everything {
		return true
	}
	return slices.Contains(s.names, namespace) ||
		slices.ContainsFunc(s.prefixes, func(p string) bool { return strings.HasPrefix(namespace, p) })
}

// ErrNamespaceNotAllowed means a request named a namespace outside its scope.
// It doesn't say which, or whether that namespace exists.
var ErrNamespaceNotAllowed = errors.New("namespace not allowed")

// namespaceFilter is what a query matches namespaces against. "Every
// namespace" is a field of its own rather than the AllNamespaces sentinel, so
// a namespace that happens to be called "all" can't drop the filter.
type namespaceFilter struct {
	everything bool
	// pattern is a PromQL regex; "" matches no namespace and must never
	// reach a query, where it would match series missing the label.
	pattern string
	// skipUnknown is set when a limited scope's pattern also matches Istio's
	// "unknown" placeholder, which stands for anyone's traffic.
	skipUnknown bool
}

func (f namespaceFilter) empty() bool { return !f.everything && f.pattern == "" }

// all is the filter for everything the scope allows.
func (s Scope) all() namespaceFilter {
	if s.everything {
		return namespaceFilter{everything: true}
	}
	parts := make([]string, 0, len(s.names)+len(s.prefixes))
	for _, name := range s.names {
		parts = append(parts, regexp.QuoteMeta(name))
	}
	for _, prefix := range s.prefixes {
		parts = append(parts, regexp.QuoteMeta(prefix)+".*")
	}
	return namespaceFilter{pattern: strings.Join(parts, "|"), skipUnknown: s.Allows(istioUnknown)}
}

// filter turns a request's namespaces into the filter to query with:
// AllNamespaces means everything the scope allows, and any name outside the
// scope is ErrNamespaceNotAllowed.
func (s Scope) filter(namespaces []string) (namespaceFilter, error) {
	if IsAllNamespaces(namespaces) {
		return s.all(), nil
	}
	for _, ns := range namespaces {
		if !s.Allows(ns) {
			return namespaceFilter{}, ErrNamespaceNotAllowed
		}
	}
	return namespaceFilter{
		pattern:     namespaceRegexPattern(namespaces),
		skipUnknown: s.Limited() && slices.Contains(namespaces, istioUnknown),
	}, nil
}

// MaskedNodeID is the ID of the "Other namespaces" node (CONTEXT.md). Every
// Workload ID contains a "/", so it can't collide with one.
const MaskedNodeID = "other-namespaces"

var maskedNode = Workload{ID: MaskedNodeID, Name: "Other namespaces", Masked: true}

// apply returns a Flow's ends as the scope shows them. ok is false when
// neither end is in the scope.
func (s Scope) apply(src, dst Workload) (_, _ Workload, ok bool) {
	srcAllowed, dstAllowed := s.Allows(src.Namespace), s.Allows(dst.Namespace)
	if !srcAllowed && !dstAllowed {
		return Workload{}, Workload{}, false
	}
	if !srcAllowed && !s.showOthers {
		src = maskedNode
	}
	if !dstAllowed && !s.showOthers {
		dst = maskedNode
	}
	return src, dst, true
}
