package topology

import (
	"testing"
	"time"
)

// SetOwnerKindTimeout shortens the kube-state-metrics lookup timeout for
// one test.
func SetOwnerKindTimeout(t *testing.T, d time.Duration) {
	t.Helper()
	old := ownerKindTimeout
	ownerKindTimeout = d
	t.Cleanup(func() { ownerKindTimeout = old })
}

// SetNamespacesTimeout shortens the namespace lookups' timeout for one test.
func SetNamespacesTimeout(t *testing.T, d time.Duration) {
	t.Helper()
	old := namespacesTimeout
	namespacesTimeout = d
	t.Cleanup(func() { namespacesTimeout = old })
}

// SetServiceLookupTimeout shortens the kube-state-metrics Service lookup
// timeout for one test.
func SetServiceLookupTimeout(t *testing.T, d time.Duration) {
	t.Helper()
	old := serviceLookupTimeout
	serviceLookupTimeout = d
	t.Cleanup(func() { serviceLookupTimeout = old })
}
