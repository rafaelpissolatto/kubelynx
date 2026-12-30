package access

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"

	"github.com/rafaelpissolatto/kubelynx/internal/topology"
)

// The sign-in modes.
const (
	// ModeNone is the default: nobody signs in.
	ModeNone = "none"
	// ModeProxy trusts the headers a login proxy in front of KubeLynx sends.
	ModeProxy = "proxy"
	// ModeOIDC signs users in with an OpenID Connect identity provider.
	ModeOIDC = "oidc"
)

// User is who a sign-in mode says is making a request.
type User struct {
	Name string
	// Email is empty when the sign-in mode doesn't know it. Rules match it
	// like Name.
	Email  string
	Groups []string
}

// display is how the user is shown and logged. Name can be an opaque ID, so
// the email goes first.
func (u User) display() string {
	if u.Email != "" {
		return u.Email
	}
	return u.Name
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

// NewAuthenticator returns the Authenticator for a sign-in mode, nil for
// ModeNone. proxy is only used by ModeProxy, and idp by ModeOIDC.
func NewAuthenticator(mode string, proxy ProxyConfig, idp OIDCConfig) (Authenticator, error) {
	switch mode {
	case ModeNone:
		return nil, nil
	case ModeProxy:
		auth, err := newProxyAuth(proxy)
		if err != nil {
			return nil, err
		}
		return auth, nil
	case ModeOIDC:
		auth, err := newOIDCAuth(idp)
		if err != nil {
			return nil, err
		}
		return auth, nil
	default:
		return nil, fmt.Errorf("sign-in mode %q isn't available (valid: %s, %s, %s)", mode, ModeNone, ModeProxy, ModeOIDC)
	}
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
		return nil, fmt.Errorf("sign-in mode %q and its authenticator don't match", mode)
	}
	if rules != nil && auth == nil {
		return nil, errors.New("access rules need a sign-in mode: without one there is no user to apply them to")
	}
	return &Gate{mode: mode, auth: auth, rules: rules}, nil
}

// SignInHandler serves /auth/ for a mode that signs users in itself, and is
// nil for the others.
func (g *Gate) SignInHandler() http.Handler {
	if auth, ok := g.auth.(interface{ Handler() http.Handler }); ok {
		return auth.Handler()
	}
	return nil
}

// signInHeader tells the UI, on a 401, that it can send the user to loginPath.
const signInHeader = "KubeLynx-Sign-In"

// Wrap puts the gate in front of next, which reads the result with
// FromContext. With sign-in off every request passes, unlimited.
func (g *Gate) Wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := Identity{Mode: g.mode, Scope: topology.FullScope()}
		if g.auth != nil {
			// Responses now depend on the user, so nothing may store them.
			w.Header().Set("Cache-Control", "no-store")
			user, err := g.auth.Authenticate(r)
			if err == nil && user.Name == "" {
				err = errors.New("no user name")
			}
			if err != nil {
				// The client only learns that it isn't signed in; the reason
				// is for whoever set up the sign-in.
				level := slog.LevelWarn
				if errors.Is(err, errNoSession) {
					level = slog.LevelDebug
				}
				slog.Log(r.Context(), level, "sign-in refused", "reason", err, "remote_addr", r.RemoteAddr)
				if g.mode == ModeOIDC {
					w.Header().Set(signInHeader, ModeOIDC)
				}
				http.Error(w, "sign-in required", http.StatusUnauthorized)
				return
			}
			id.User = user.display()
			if g.rules != nil {
				id.Scope, id.Teams = g.rules.resolve(user)
			}
		}
		next.ServeHTTP(w, r.WithContext(WithIdentity(r.Context(), id)))
	})
}
