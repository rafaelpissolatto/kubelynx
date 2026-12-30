package access

import (
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"regexp"
	"strings"
)

// Headers oauth2-proxy sends its upstream, which are ProxyConfig's defaults.
const (
	DefaultUserHeader   = "X-Forwarded-User"
	DefaultEmailHeader  = "X-Forwarded-Email"
	DefaultGroupsHeader = "X-Forwarded-Groups"
)

// ProxyConfig sets up ModeProxy.
type ProxyConfig struct {
	// TrustedProxies are the CIDRs whose connections may say who the user is.
	// Anyone who can connect from one can claim to be an Admin.
	TrustedProxies []string
	UserHeader     string
	// EmailHeader and GroupsHeader are not read when empty.
	EmailHeader  string
	GroupsHeader string
}

type proxyAuth struct {
	trusted             []netip.Prefix
	user, email, groups string
}

// headerName leaves out "_", which many servers and proxies treat as "-":
// a header spelled that way may not be the one the login proxy cleans up.
var headerName = regexp.MustCompile(`^[A-Za-z0-9-]+$`)

func newProxyAuth(c ProxyConfig) (*proxyAuth, error) {
	a := &proxyAuth{user: c.UserHeader, email: c.EmailHeader, groups: c.GroupsHeader}
	for _, cidr := range c.TrustedProxies {
		prefix, err := netip.ParsePrefix(cidr)
		if err != nil {
			return nil, fmt.Errorf("trusted proxy %q must be a CIDR, such as 10.0.0.5/32", cidr)
		}
		if prefix != prefix.Masked() {
			return nil, fmt.Errorf("trusted proxy %q covers more than that address: use %s for the whole range, or /%d for one address",
				cidr, prefix.Masked(), prefix.Addr().BitLen())
		}
		a.trusted = append(a.trusted, prefix)
	}
	if len(a.trusted) == 0 {
		return nil, errors.New("sign-in through a proxy needs the proxy's address: without a trusted proxy, nobody could sign in")
	}

	if a.user == "" {
		return nil, errors.New("sign-in through a proxy needs a user header")
	}
	seen := map[string]bool{}
	for _, name := range []string{a.user, a.email, a.groups} {
		if name == "" {
			continue
		}
		if !headerName.MatchString(name) {
			return nil, fmt.Errorf("header name %q may only use letters, digits and dashes", name)
		}
		if key := http.CanonicalHeaderKey(name); seen[key] {
			return nil, fmt.Errorf("header %q can't be used twice", name)
		} else {
			seen[key] = true
		}
	}
	return a, nil
}

// Authenticate reads the user from the headers, but only on a connection from
// a trusted proxy: from anywhere else they are whatever the client typed.
func (a *proxyAuth) Authenticate(r *http.Request) (User, error) {
	// The connection's own address, never X-Forwarded-For, which is a header
	// like any other.
	peer, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		return User{}, errors.New("the connection has no usable address")
	}
	if !a.trusts(peer.Addr()) {
		return User{}, errors.New("the connection isn't from a trusted proxy")
	}

	name, err := single(r, a.user)
	if err != nil {
		return User{}, err
	}
	if name == "" {
		return User{}, fmt.Errorf("the proxy sent no %s header", a.user)
	}
	email, err := single(r, a.email)
	if err != nil {
		return User{}, err
	}
	joined, err := single(r, a.groups)
	if err != nil {
		return User{}, err
	}
	var groups []string
	for group := range strings.SplitSeq(joined, ",") {
		if group = strings.TrimSpace(group); group != "" {
			groups = append(groups, group)
		}
	}
	return User{Name: name, Email: email, Groups: groups}, nil
}

func (a *proxyAuth) trusts(addr netip.Addr) bool {
	// A dual-stack listener reports IPv4 clients as ::ffff:a.b.c.d.
	addr = addr.Unmap().WithZone("")
	for _, prefix := range a.trusted {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

// single returns the header's value, or "" without one. A repeated header is
// refused: a proxy that adds its own next to the client's sends exactly that,
// and nothing says which of the two is the proxy's.
func single(r *http.Request, header string) (string, error) {
	if header == "" {
		return "", nil
	}
	values := r.Header.Values(header)
	switch len(values) {
	case 0:
		return "", nil
	case 1:
		return strings.TrimSpace(values[0]), nil
	default:
		return "", fmt.Errorf("the request has more than one %s header", header)
	}
}
