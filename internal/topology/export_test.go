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
