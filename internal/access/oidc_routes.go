package access

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"html/template"
	"log/slog"
	"net/http"
	"net/url"
	"strings"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

const (
	loginPath    = "/auth/login"
	callbackPath = "/auth/callback"
	logoutPath   = "/auth/logout"

	// loginSeconds is how long someone may take on the provider's pages.
	loginSeconds = 15 * 60
	// maxReturn keeps a login cookie within the 4 KB browsers accept.
	maxReturn = 2048
	// maxLogins is how many tabs may be signing in at once. Unfinished ones
	// would otherwise pile up in the Cookie header until a proxy refuses it.
	maxLogins = 3
)

// login is a sign-in that has left for the identity provider. It waits in a
// cookie of the browser that started it, so only that browser can finish it,
// and signed-out clients can't fill KubeLynx's memory.
type login struct {
	State    string
	Nonce    string
	Verifier string
	Return   string
}

// Handler serves /auth/.
func (a *oidcAuth) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+loginPath, a.login)
	mux.HandleFunc("GET "+callbackPath, a.callback)
	mux.HandleFunc("POST "+logoutPath, a.logout)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		// The callback's address holds a code.
		w.Header().Set("Referrer-Policy", "no-referrer")
		mux.ServeHTTP(w, r)
	})
}

func (a *oidcAuth) login(w http.ResponseWriter, r *http.Request) {
	back := safeReturn(r.URL.Query().Get("return"))
	provider, err := a.discover()
	if err != nil {
		a.refuse(w, r, back, &signInError{unreachable, err})
		return
	}

	var unfinished []string
	for _, c := range r.Cookies() {
		if strings.HasPrefix(c.Name, a.cookie("login-")) {
			unfinished = append(unfinished, c.Name)
		}
	}
	if len(unfinished) >= maxLogins {
		for _, name := range unfinished {
			a.setCookie(w, name, "", -1)
		}
	}

	l := login{State: rand.Text(), Nonce: rand.Text(), Verifier: oauth2.GenerateVerifier(), Return: back}
	value, err := json.Marshal(l)
	if err != nil {
		a.refuse(w, r, back, &signInError{misconfigured, err})
		return
	}
	a.setCookie(w, a.loginCookie(l.State), base64.RawURLEncoding.EncodeToString(value), loginSeconds)
	target := a.oauth(provider, "").AuthCodeURL(l.State, oidc.Nonce(l.Nonce), oauth2.S256ChallengeOption(l.Verifier))
	// nosemgrep: go.lang.security.injection.open-redirect.open-redirect -- the provider's own endpoint; the request only fills l.Return, which goes in the cookie
	http.Redirect(w, r, target, http.StatusSeeOther)
}

func (a *oidcAuth) callback(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	l, ok := a.startedLogin(r, query.Get("state"))
	if !ok {
		a.refuse(w, r, "/", &signInError{expired, errors.New("this browser has no sign-in with that state")})
		return
	}
	a.setCookie(w, a.loginCookie(l.State), "", -1)

	if code := query.Get("error"); code != "" {
		kind := misconfigured
		if code == "access_denied" {
			kind = denied
		}
		a.refuse(w, r, l.Return, &signInError{kind, errors.New("the identity provider answered: " + shorten(code+" "+query.Get("error_description")))})
		return
	}
	code := query.Get("code")
	if code == "" {
		a.refuse(w, r, l.Return, &signInError{misconfigured, errors.New("the identity provider sent no code")})
		return
	}
	user, err := a.signIn(r.Context(), code, l)
	if err != nil {
		a.refuse(w, r, l.Return, err)
		return
	}

	// The browser's previous session would otherwise live on without a cookie.
	a.endSession(r)
	a.setCookie(w, a.sessionCookie(), a.sessions.create(user), int(a.config.SessionLifetime.Seconds()))
	slog.InfoContext(r.Context(), "signed in", "user", user.display(), "groups", len(user.Groups))
	// nosemgrep: go.lang.security.injection.open-redirect.open-redirect -- always this site: publicURL is configured, and safeReturn only passes a path
	http.Redirect(w, r, a.publicURL+l.Return, http.StatusSeeOther)
}

// logout ends the KubeLynx session only, not the identity provider's.
func (a *oidcAuth) logout(w http.ResponseWriter, r *http.Request) {
	if err := a.crossSite.Check(r); err != nil {
		http.Error(w, "sign out from KubeLynx itself", http.StatusForbidden)
		return
	}
	a.endSession(r)
	a.setCookie(w, a.sessionCookie(), "", -1)
	w.WriteHeader(http.StatusNoContent)
}

func (a *oidcAuth) endSession(r *http.Request) {
	if cookie, err := r.Cookie(a.sessionCookie()); err == nil {
		a.sessions.end(cookie.Value)
	}
}

// startedLogin returns the login this browser started with state.
func (a *oidcAuth) startedLogin(r *http.Request, state string) (login, bool) {
	var l login
	if state == "" {
		return l, false
	}
	cookie, err := r.Cookie(a.loginCookie(state))
	if err != nil {
		return l, false
	}
	value, err := base64.RawURLEncoding.DecodeString(cookie.Value)
	if err != nil || json.Unmarshal(value, &l) != nil {
		return l, false
	}
	// A cookie is whatever the browser sends.
	l.Return = safeReturn(l.Return)
	return l, same(l.State, state) && l.Nonce != "" && l.Verifier != ""
}

func same(a, b string) bool {
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

// safeReturn returns where to go after signing in: raw if it is a path on this
// site, otherwise the front page.
func safeReturn(raw string) string {
	const front = "/"
	if len(raw) > maxReturn || !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") {
		return front
	}
	// Browsers read "\" as "/", and drop tabs and newlines.
	if strings.ContainsFunc(raw, func(r rune) bool { return r == '\\' || r < ' ' || r == 0x7f }) {
		return front
	}
	u, err := url.Parse(raw)
	if err != nil || u.IsAbs() || u.Host != "" || strings.HasPrefix(u.Path, "/auth/") {
		return front
	}
	return raw
}

// cookie names a cookie. Browsers only accept the __Host- prefix over https
// and from this exact host, so no other site under the same domain can plant
// one.
func (a *oidcAuth) cookie(name string) string {
	if a.secure {
		return "__Host-kubelynx-" + name
	}
	return "kubelynx-" + name
}

func (a *oidcAuth) sessionCookie() string { return a.cookie("session") }

// loginCookie has a name per login, so that tabs signing in at the same time
// don't overwrite each other's.
func (a *oidcAuth) loginCookie(state string) string {
	return a.cookie("login-" + state[:min(len(state), 8)])
}

// setCookie deletes the cookie when maxAge is negative.
func (a *oidcAuth) setCookie(w http.ResponseWriter, name, value string, maxAge int) {
	// Secure is off only for a public URL that is plain http, where browsers
	// would drop the cookie.
	// nosemgrep: go.lang.security.audit.net.cookie-missing-secure.cookie-missing-secure -- see above
	http.SetCookie(w, &http.Cookie{ // #nosec G124 -- see above
		Name:     name,
		Value:    value,
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   a.secure,
		// Lax, not Strict: the callback is a link from the provider's site.
		SameSite: http.SameSiteLaxMode,
	})
}

// refusal is what a user is told about a failed sign-in. The reason is for
// whoever reads the log.
type refusal struct {
	status  int
	Title   string
	Message string
}

var (
	unreachable = refusal{http.StatusBadGateway, "Sign-in isn't available right now",
		"KubeLynx can't reach your organisation's sign-in service. Try again in a moment. If it keeps happening, tell your admin: the KubeLynx log says why."}
	misconfigured = refusal{http.StatusBadGateway, "Sign-in didn't work",
		"KubeLynx and your organisation's sign-in service didn't understand each other. Try again. If it keeps happening, tell your admin: the KubeLynx log says why."}
	denied = refusal{http.StatusForbidden, "You weren't signed in",
		"Your organisation's sign-in service didn't let you in, or you cancelled. If you should have access, ask your admin."}
	unverified = refusal{http.StatusForbidden, "Your email address isn't verified",
		"Verify it with your organisation's sign-in service, then try again."}
	expired = refusal{http.StatusBadRequest, "This sign-in has expired",
		"It took too long, was already used, or was started in another browser or at another address. Try again from here."}
)

type signInError struct {
	refusal
	reason error
}

func (e *signInError) Error() string { return e.reason.Error() }
func (e *signInError) Unwrap() error { return e.reason }

var refusalPage = template.Must(template.New("refusal").Parse(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>{{.Title}} · KubeLynx</title>
<style>
:root { color-scheme: light dark; --text: light-dark(#1f2933, #e5e7eb); --bg: light-dark(#fff, #16181d); --line: light-dark(#cbd2d9, #3b4048); }
body { margin: 0; min-height: 100vh; display: grid; place-content: center; font: 16px/1.5 system-ui, sans-serif; color: var(--text); background: var(--bg); }
main { max-width: 28rem; padding: 2rem; }
h1 { font-size: 1.25rem; margin: 1rem 0 .5rem; }
a { display: inline-block; margin-top: .5rem; padding: .375rem .75rem; border: 1px solid var(--line); border-radius: 6px; color: inherit; text-decoration: none; }
</style>
<main>
<img src="/logo.svg" alt="KubeLynx" width="40" height="40">
<h1>{{.Title}}</h1>
<p>{{.Message}}</p>
<a href="{{.Retry}}">Try again</a>
</main>
</html>
`))

// refuse logs why nobody was signed in and shows a page that leads back to
// signing in.
func (a *oidcAuth) refuse(w http.ResponseWriter, r *http.Request, back string, err error) {
	shown := misconfigured
	var known *signInError
	if errors.As(err, &known) {
		shown = known.refusal
	}
	slog.WarnContext(r.Context(), "sign-in failed", "reason", err, "remote_addr", r.RemoteAddr)
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(shown.status)
	_ = refusalPage.Execute(w, struct {
		refusal
		Retry string
	}{shown, loginPath + "?" + url.Values{"return": {back}}.Encode()})
}
