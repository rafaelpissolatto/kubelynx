package access

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

// OIDCConfig's defaults.
const (
	DefaultOIDCScopes          = "openid,email,profile"
	DefaultOIDCUsernameClaim   = "email"
	DefaultOIDCGroupsClaim     = "groups"
	DefaultOIDCSessionLifetime = 8 * time.Hour
)

const (
	// oidcTimeout bounds each request to the identity provider.
	oidcTimeout = 10 * time.Second
	// discoveryRetry is how long a failed discovery is reported without
	// trying again, so that signed-out clients can't make KubeLynx hammer a
	// provider that is down.
	discoveryRetry = 5 * time.Second
	// maxLogged bounds what is logged of the provider's own words.
	maxLogged = 300
)

// OIDCConfig sets up ModeOIDC.
type OIDCConfig struct {
	// IssuerURL must be exactly what the provider calls itself, trailing
	// slash included. Browsers and KubeLynx both connect to it.
	IssuerURL string
	ClientID  string
	// ClientSecretFile is re-read on every sign-in, so that a rotated Secret
	// applies without a restart.
	ClientSecretFile string
	// PublicURL is where browsers open KubeLynx, without a path.
	PublicURL string
	Scopes    []string
	// UsernameClaim and GroupsClaim name ID token claims. GroupsClaim is not
	// read when empty.
	UsernameClaim   string
	GroupsClaim     string
	SessionLifetime time.Duration
	// CAFile adds to the system's trusted certificates. Optional.
	CAFile string
}

// errNoSession is a request from someone who hasn't signed in yet, or whose
// session ended. That is how every visit starts, so it isn't worth a warning.
var errNoSession = errors.New("no session")

type oidcAuth struct {
	config    OIDCConfig
	publicURL string // scheme and host only
	secure    bool   // publicURL is https
	issuerTLS bool   // so is the issuer
	client    *http.Client
	sessions  *sessions
	crossSite *http.CrossOriginProtection

	warnUnverifiable sync.Once

	mu        sync.Mutex
	provider  *oidc.Provider
	failure   error
	failureAt time.Time
}

func newOIDCAuth(c OIDCConfig) (*oidcAuth, error) {
	issuer, err := httpURL("the issuer URL", c.IssuerURL)
	if err != nil {
		return nil, err
	}
	public, err := httpURL("the public URL", c.PublicURL)
	if err != nil {
		return nil, err
	}
	if strings.Trim(public.Path, "/") != "" {
		return nil, fmt.Errorf("the public URL %q must not have a path: KubeLynx can't be served under one", c.PublicURL)
	}
	switch {
	case c.ClientID == "":
		return nil, errors.New("signing in with OpenID Connect needs a client ID")
	case c.ClientSecretFile == "":
		return nil, errors.New("signing in with OpenID Connect needs a client secret file")
	case !slices.Contains(c.Scopes, oidc.ScopeOpenID):
		return nil, fmt.Errorf("the scopes must include %q", oidc.ScopeOpenID)
	case c.UsernameClaim == "":
		return nil, errors.New("signing in with OpenID Connect needs a username claim")
	case c.SessionLifetime < time.Minute:
		return nil, fmt.Errorf("the session lifetime must be at least 1m, got %s", c.SessionLifetime)
	}

	a := &oidcAuth{
		config:    c,
		publicURL: public.Scheme + "://" + public.Host,
		secure:    public.Scheme == "https",
		issuerTLS: issuer.Scheme == "https",
		sessions:  newSessions(c.SessionLifetime),
		crossSite: http.NewCrossOriginProtection(),
	}
	// Without this, a proxy that changes the Host header breaks signing out.
	if err := a.crossSite.AddTrustedOrigin(a.publicURL); err != nil {
		return nil, fmt.Errorf("the public URL %q isn't usable: %w", c.PublicURL, err)
	}
	// Fail now on a misconfigured Secret mount, not at the first sign-in.
	if _, err := a.clientSecret(); err != nil {
		return nil, err
	}
	if a.client, err = oidcClient(c.CAFile); err != nil {
		return nil, err
	}
	if issuer.Scheme == "http" {
		slog.Warn("the identity provider is used over plain HTTP: anyone on the way can sign in as someone else", "issuer", c.IssuerURL)
	}
	if !a.secure && !isLoopback(public.Hostname()) {
		slog.Warn("the public URL is plain HTTP: anyone on the way can take over a session", "public_url", a.publicURL)
	}
	return a, nil
}

func httpURL(what, raw string) (*url.URL, error) {
	if raw == "" {
		return nil, fmt.Errorf("signing in with OpenID Connect needs %s", what)
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("%s must start with https:// or http://", what)
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, fmt.Errorf("%s must not have credentials, a query or a fragment", what)
	}
	return u, nil
}

func isLoopback(host string) bool {
	return host == "localhost" || strings.HasSuffix(host, ".localhost") || host == "127.0.0.1" || host == "::1"
}

func oidcClient(caFile string) (*http.Client, error) {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	if caFile != "" {
		pem, err := os.ReadFile(caFile) // #nosec G304 -- operator-supplied config file path
		if err != nil {
			return nil, fmt.Errorf("reading the identity provider's CA file: %w", err)
		}
		pool, err := x509.SystemCertPool()
		if err != nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("the identity provider's CA file %s holds no PEM certificate", caFile)
		}
		transport.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	}
	return &http.Client{
		Transport: transport,
		Timeout:   oidcTimeout,
		// A 307 would send the client secret on to wherever it points.
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if first := via[0].URL; req.URL.Scheme != first.Scheme || req.URL.Host != first.Host {
				return errors.New("the identity provider redirected to another site")
			}
			if len(via) >= 5 {
				return errors.New("the identity provider redirected too many times")
			}
			return nil
		},
	}, nil
}

func (a *oidcAuth) clientSecret() (string, error) {
	b, err := os.ReadFile(a.config.ClientSecretFile)
	if err != nil {
		return "", fmt.Errorf("reading the client secret file: %w", err)
	}
	secret := strings.TrimSpace(string(b))
	if secret == "" {
		return "", fmt.Errorf("the client secret file %s is empty", a.config.ClientSecretFile)
	}
	return secret, nil
}

// Authenticate finds the session the request's cookie names.
func (a *oidcAuth) Authenticate(r *http.Request) (User, error) {
	cookie, err := r.Cookie(a.sessionCookie())
	if err != nil {
		return User{}, errNoSession
	}
	user, ok := a.sessions.user(cookie.Value)
	if !ok {
		return User{}, errNoSession
	}
	return user, nil
}

// discover returns the identity provider, asking for its settings until that
// has worked once. KubeLynx can therefore start before its provider does.
func (a *oidcAuth) discover() (*oidc.Provider, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.provider != nil {
		return a.provider, nil
	}
	if a.failure != nil && time.Since(a.failureAt) < discoveryRetry {
		return nil, a.failure
	}
	// Not the request's context: others are waiting for the answer too.
	ctx, cancel := context.WithTimeout(oidc.ClientContext(context.Background(), a.client), oidcTimeout)
	defer cancel()
	provider, err := oidc.NewProvider(ctx, a.config.IssuerURL)
	if err == nil {
		err = a.checkEndpoints(provider)
	}
	if err != nil {
		a.failure, a.failureAt = fmt.Errorf("asking the identity provider for its settings: %s", shorten(err.Error())), time.Now()
		return nil, a.failure
	}
	a.provider, a.failure = provider, nil
	return provider, nil
}

// checkEndpoints refuses a provider that would have an https issuer's users,
// client secret or signing keys travel over plain HTTP.
func (a *oidcAuth) checkEndpoints(p *oidc.Provider) error {
	var doc struct {
		JWKS string `json:"jwks_uri"`
	}
	if err := p.Claims(&doc); err != nil {
		return err
	}
	for name, endpoint := range map[string]string{
		"authorization_endpoint": p.Endpoint().AuthURL,
		"token_endpoint":         p.Endpoint().TokenURL,
		"jwks_uri":               doc.JWKS,
	} {
		u, err := url.Parse(endpoint)
		if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
			return fmt.Errorf("it has no usable %s", name)
		}
		if u.Scheme == "http" && a.issuerTLS {
			return fmt.Errorf("its %s isn't https", name)
		}
	}
	return nil
}

// CheckProvider logs whether the identity provider answers, so that a wrong
// setting shows in the log at startup and not only at the first sign-in.
func (a *oidcAuth) CheckProvider() {
	if _, err := a.discover(); err != nil {
		slog.Warn("nobody can sign in yet", "issuer", a.config.IssuerURL, "reason", err)
		return
	}
	slog.Info("identity provider found", "issuer", a.config.IssuerURL)
}

func (a *oidcAuth) oauth(p *oidc.Provider, secret string) *oauth2.Config {
	return &oauth2.Config{
		ClientID:     a.config.ClientID,
		ClientSecret: secret,
		Endpoint:     p.Endpoint(),
		RedirectURL:  a.publicURL + callbackPath,
		Scopes:       a.config.Scopes,
	}
}

// signIn trades the code from the callback for an ID token, verifies it and
// returns its user. The tokens go no further than this function.
func (a *oidcAuth) signIn(ctx context.Context, code string, login login) (User, error) {
	provider, err := a.discover()
	if err != nil {
		return User{}, &signInError{unreachable, err}
	}
	secret, err := a.clientSecret()
	if err != nil {
		return User{}, &signInError{misconfigured, err}
	}
	ctx = oidc.ClientContext(ctx, a.client)
	token, err := a.oauth(provider, secret).Exchange(ctx, code, oauth2.VerifierOption(login.Verifier))
	if err != nil {
		var refused *oauth2.RetrieveError
		if !errors.As(err, &refused) {
			return User{}, &signInError{unreachable, fmt.Errorf("trading the code for a token: %w", err)}
		}
		// Its Error() can hold the whole response.
		reason := strings.NewReplacer(secret, "[secret]", code, "[code]").Replace(refused.ErrorCode + " " + refused.ErrorDescription)
		return User{}, &signInError{misconfigured, fmt.Errorf("the identity provider refused the code or the client secret: %s %s", refused.Response.Status, shorten(reason))}
	}
	raw, ok := token.Extra("id_token").(string)
	if !ok {
		return User{}, &signInError{misconfigured, errors.New("the identity provider sent no ID token")}
	}
	idToken, err := provider.Verifier(&oidc.Config{ClientID: a.config.ClientID}).Verify(ctx, raw)
	if err != nil {
		return User{}, &signInError{misconfigured, fmt.Errorf("the ID token isn't valid: %w", err)}
	}
	if !same(idToken.Nonce, login.Nonce) {
		return User{}, &signInError{misconfigured, errors.New("the ID token is for another sign-in: its nonce is wrong")}
	}
	var claims map[string]json.RawMessage
	if err := idToken.Claims(&claims); err != nil {
		return User{}, &signInError{misconfigured, fmt.Errorf("the ID token's claims aren't readable: %w", err)}
	}
	return a.user(claims)
}

func (a *oidcAuth) user(claims map[string]json.RawMessage) (User, error) {
	var user User
	if err := json.Unmarshal(claims[a.config.UsernameClaim], &user.Name); err != nil || strings.TrimSpace(user.Name) == "" {
		return User{}, &signInError{misconfigured, fmt.Errorf("the ID token has no %q claim to take the user's name from", a.config.UsernameClaim)}
	}
	// Access rules list people by email, so whoever can put any address on
	// their account could otherwise become an Admin.
	if a.config.UsernameClaim == "email" {
		verified, ok := claims["email_verified"]
		if !ok {
			a.warnUnverifiable.Do(func() {
				slog.Warn("the identity provider doesn't say whether it verified email addresses: unless it does, list groups in the access rules, not people")
			})
		} else if s := string(verified); s != "true" && s != `"true"` {
			return User{}, &signInError{unverified, fmt.Errorf("the identity provider hasn't verified the email address %q", user.Name)}
		}
	}
	user.Groups = a.groups(claims, user.Name)
	return user, nil
}

// groups returns no groups when they can't be read, which gives the user less
// access, never more.
func (a *oidcAuth) groups(claims map[string]json.RawMessage, user string) []string {
	name := a.config.GroupsClaim
	if name == "" {
		return nil
	}
	raw, ok := claims[name]
	if !ok {
		// How Microsoft Entra ID says it left out the groups of a user who is
		// in too many: a pointer to them, or just that there are some.
		var elsewhere map[string]json.RawMessage
		_ = json.Unmarshal(claims["_claim_names"], &elsewhere)
		if _, pointed := elsewhere[name]; pointed || string(claims["hasgroups"]) == "true" {
			slog.Warn("the user is in too many groups for the ID token, so they count as being in none", "user", user, "claim", name)
		}
		return nil
	}
	var groups []string
	if err := json.Unmarshal(raw, &groups); err == nil {
		return groups
	}
	var one string
	if err := json.Unmarshal(raw, &one); err == nil && one != "" {
		return []string{one}
	}
	slog.Warn("the groups claim isn't a list of names, so the user counts as being in none", "user", user, "claim", name)
	return nil
}

func shorten(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > maxLogged {
		return strings.ToValidUTF8(s[:maxLogged], "") + "…"
	}
	return s
}
