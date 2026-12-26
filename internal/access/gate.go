package access

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

// ModeNone is the default sign-in mode: nobody signs in.
const ModeNone = "none"

// User is who a sign-in mode says is making a request.
type User struct {
	Name   string
	Groups []string
}

// Authenticator is a sign-in mode: it finds the user behind a request, or
// returns an error when nobody is signed in.
type Authenticator interface {
	Authenticate(r *http.Request) (User, error)
}

// Identity is who is making a request and what they may see. The zero value
// may see nothing.
type Identity struct {
	Mode  string
	User  string
	Teams []string
	Scope topology.Scope
}

type identityKey struct{}

// WithIdentity returns a context carrying id.
func WithIdentity(ctx context.Context, id Identity) context.Context {
	return context.WithValue(ctx, identityKey{}, id)
}

// FromContext returns the request's Identity. Without one it's the zero value,
// so a handler that isn't behind a Gate shows nothing rather than everything.
func FromContext(ctx context.Context) Identity {
	id, _ := ctx.Value(identityKey{}).(Identity)
	return id
}

// Gate decides who gets through to /api/, and with which Scope.
type Gate struct {
	mode  string
	auth  Authenticator
	rules *Rules
}

// NewGate returns the gate for a sign-in mode. auth is nil exactly when mode
// is ModeNone; rules is nil when access rules are off.
func NewGate(mode string, auth Authenticator, rules *Rules) (*Gate, error) {
	if (mode == ModeNone) != (auth == nil) {
		return nil, fmt.Errorf("sign-in mode %q isn't available (valid: %s)", mode, ModeNone)
	}
	if rules != nil && auth == nil {
		return nil, errors.New("access rules need a sign-in mode: without one there is no user to apply them to")
	}
	return &Gate{mode: mode, auth: auth, rules: rules}, nil
}

// Wrap puts the gate in front of next, which reads the result with
// FromContext. With sign-in off every request passes, unlimited.
func (g *Gate) Wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := Identity{Mode: g.mode, Scope: topology.FullScope()}
		if g.auth != nil {
			// Responses now depend on the user, so nothing may store them.
			w.Header().Set("Cache-Control", "no-store")
			user, err := g.auth.Authenticate(r)
			if err != nil || user.Name == "" {
				http.Error(w, "sign-in required", http.StatusUnauthorized)
				return
			}
			id.User = user.Name
			if g.rules != nil {
				id.Scope, id.Teams = g.rules.resolve(user)
			}
		}
		next.ServeHTTP(w, r.WithContext(WithIdentity(r.Context(), id)))
	})
}
