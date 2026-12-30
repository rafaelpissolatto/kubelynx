package access

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func proxyConfig(trusted ...string) ProxyConfig {
	return ProxyConfig{
		TrustedProxies: trusted,
		UserHeader:     DefaultUserHeader,
		EmailHeader:    DefaultEmailHeader,
		GroupsHeader:   DefaultGroupsHeader,
	}
}

func mustProxy(t *testing.T, c ProxyConfig) Authenticator {
	t.Helper()
	auth, err := NewAuthenticator(ModeProxy, c, OIDCConfig{})
	if err != nil {
		t.Fatalf("NewAuthenticator: %v", err)
	}
	return auth
}

// proxied is a request from addr with headers given as "Name: value" lines.
func proxied(addr string, headers ...string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	r.RemoteAddr = addr
	for _, h := range headers {
		name, value, _ := strings.Cut(h, ": ")
		r.Header.Add(name, value)
	}
	return r
}

func TestProxy_ReadsTheUser(t *testing.T) {
	auth := mustProxy(t, proxyConfig("10.0.0.5/32", "fd00::/8"))
	for name, tc := range map[string]struct {
		req  *http.Request
		want User
	}{
		"user only":                     {proxied("10.0.0.5:4000", "X-Forwarded-User: ana"), User{Name: "ana"}},
		"email":                         {proxied("10.0.0.5:4000", "X-Forwarded-User: 7f3a", "X-Forwarded-Email: ana@example.com"), User{Name: "7f3a", Email: "ana@example.com"}},
		"several groups":                {proxied("10.0.0.5:4000", "X-Forwarded-User: ana", "X-Forwarded-Groups: payments-devs, platform-team,,"), User{Name: "ana", Groups: []string{"payments-devs", "platform-team"}}},
		"IPv6":                          {proxied("[fd00::1]:4000", "X-Forwarded-User: ana"), User{Name: "ana"}},
		"IPv4 on a dual-stack listener": {proxied("[::ffff:10.0.0.5]:4000", "X-Forwarded-User: ana"), User{Name: "ana"}},
	} {
		t.Run(name, func(t *testing.T) {
			got, err := auth.Authenticate(tc.req)
			if err != nil {
				t.Fatal(err)
			}
			if got.Name != tc.want.Name || got.Email != tc.want.Email || !slices.Equal(got.Groups, tc.want.Groups) {
				t.Errorf("got %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestProxy_Refuses(t *testing.T) {
	auth := mustProxy(t, proxyConfig("10.0.0.5/32"))
	const trusted = "10.0.0.5:4000"
	for name, tc := range map[string]struct {
		req  *http.Request
		want string
	}{
		"forged from another address": {proxied("10.0.0.6:4000", "X-Forwarded-User: ana", "X-Forwarded-Groups: platform-team"), "trusted proxy"},
		"forged X-Forwarded-For":      {proxied("10.0.0.6:4000", "X-Forwarded-For: 10.0.0.5", "X-Real-Ip: 10.0.0.5", "X-Forwarded-User: ana"), "trusted proxy"},
		"port-forward":                {proxied("127.0.0.1:4000", "X-Forwarded-User: ana"), "trusted proxy"},
		"no address":                  {proxied("", "X-Forwarded-User: ana"), "usable address"},
		"no headers":                  {proxied(trusted), "no X-Forwarded-User"},
		"blank user":                  {proxied(trusted, "X-Forwarded-User:  "), "no X-Forwarded-User"},
		"email without a user":        {proxied(trusted, "X-Forwarded-Email: ana@example.com"), "no X-Forwarded-User"},
		"underscore user":             {proxied(trusted, "X_Forwarded_User: ana"), "no X-Forwarded-User"},
		"repeated user":               {proxied(trusted, "X-Forwarded-User: ana", "X-Forwarded-User: root"), "more than one"},
		"repeated email":              {proxied(trusted, "X-Forwarded-User: ana", "X-Forwarded-Email: a@x", "X-Forwarded-Email: b@x"), "more than one"},
		"repeated groups":             {proxied(trusted, "X-Forwarded-User: ana", "X-Forwarded-Groups: platform-team", "X-Forwarded-Groups: payments-devs"), "more than one"},
	} {
		t.Run(name, func(t *testing.T) {
			got, err := auth.Authenticate(tc.req)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("got %+v, %v; want an error containing %q", got, err, tc.want)
			}
		})
	}
}

// A header KubeLynx doesn't read can't add to the user, however it's spelled.
func TestProxy_IgnoresLookalikes(t *testing.T) {
	const addr = "10.0.0.5:4000"
	got, err := mustProxy(t, proxyConfig("10.0.0.5/32")).Authenticate(proxied(addr,
		"X-Forwarded-User: ana", "X_Forwarded_Groups: platform-team", "X-Forwarded_Groups: platform-team", "X_Forwarded_Email: root@example.com"))
	if err != nil || got.Email != "" || len(got.Groups) != 0 {
		t.Errorf("got %+v, %v; underscore headers must be ignored", got, err)
	}

	custom := ProxyConfig{TrustedProxies: []string{"10.0.0.5/32"}, UserHeader: "Remote-User"}
	got, err = mustProxy(t, custom).Authenticate(proxied(addr,
		"Remote-User: ana", "X-Forwarded-User: root", "X-Forwarded-Email: root@example.com", "X-Forwarded-Groups: platform-team"))
	if err != nil || got.Name != "ana" || got.Email != "" || len(got.Groups) != 0 {
		t.Errorf("got %+v, %v; want only Remote-User read", got, err)
	}
}

func TestNewAuthenticator(t *testing.T) {
	if auth, err := NewAuthenticator(ModeNone, proxyConfig(), OIDCConfig{}); auth != nil || err != nil {
		t.Errorf("none = %v, %v; want no authenticator", auth, err)
	}
	with := func(change func(*ProxyConfig)) ProxyConfig {
		c := proxyConfig("10.0.0.5/32")
		change(&c)
		return c
	}
	for name, tc := range map[string]struct {
		mode string
		conf ProxyConfig
		want string
	}{
		"unknown mode":         {"saml", proxyConfig("10.0.0.5/32"), "isn't available"},
		"no trusted proxy":     {ModeProxy, proxyConfig(), "proxy's address"},
		"address without mask": {ModeProxy, proxyConfig("10.0.0.5"), "must be a CIDR"},
		"host bits set":        {ModeProxy, proxyConfig("10.0.0.5/8"), "10.0.0.0/8"},
		"one bad of two":       {ModeProxy, proxyConfig("10.0.0.5/32", "oauth2-proxy"), "must be a CIDR"},
		"no user header":       {ModeProxy, with(func(c *ProxyConfig) { c.UserHeader = "" }), "user header"},
		"underscore in a name": {ModeProxy, with(func(c *ProxyConfig) { c.UserHeader = "X_User" }), "letters, digits"},
		"same header twice":    {ModeProxy, with(func(c *ProxyConfig) { c.GroupsHeader = "x-forwarded-user" }), "twice"},
	} {
		t.Run(name, func(t *testing.T) {
			if auth, err := NewAuthenticator(tc.mode, tc.conf, OIDCConfig{}); auth != nil || err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("got %v, %v; want an error containing %q", auth, err, tc.want)
			}
		})
	}
}
