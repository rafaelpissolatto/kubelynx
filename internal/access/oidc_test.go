package access

import (
	"bytes"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	testClientID = "kubelynx"
	testSecret   = "client-secret-value"
	testCode     = "authorization-code-value"
)

var signingKey, otherKey = mustKey(), mustKey()

func mustKey() *rsa.PrivateKey {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		panic(err)
	}
	return key
}

// issuer is an identity provider that signs in whoever asks, with claims a
// test can spoil.
type issuer struct {
	*httptest.Server
	mu        sync.Mutex
	down      bool
	key       *rsa.PrivateKey
	claims    map[string]any    // merged into the ID token's; nil deletes one
	callback  map[string]string // merged into the callback's query
	discovery map[string]string // merged into the discovery document
	tokenErr  string            // body of a 400 from the token endpoint
	secret    string
	nonce     string
	challenge string
	scope     string
	tokens    []string
	hits      int
}

func newIssuer(t *testing.T, start func(http.Handler) *httptest.Server) *issuer {
	t.Helper()
	i := &issuer{key: signingKey, secret: testSecret, claims: map[string]any{"email": "ana@example.com", "groups": []string{"payments-devs"}}}
	i.Server = start(i)
	t.Cleanup(i.Close)
	return i
}

func (i *issuer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	i.mu.Lock()
	defer i.mu.Unlock()
	i.hits++
	if i.down {
		http.Error(w, "down for maintenance", http.StatusServiceUnavailable)
		return
	}
	reply := func(v any) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(v)
	}
	switch r.URL.Path {
	case "/.well-known/openid-configuration":
		doc := map[string]string{
			"issuer": i.URL, "authorization_endpoint": i.URL + "/authorize",
			"token_endpoint": i.URL + "/token", "jwks_uri": i.URL + "/keys",
		}
		for k, v := range i.discovery {
			doc[k] = v
		}
		reply(doc)
	case "/keys":
		reply(map[string]any{"keys": []any{map[string]string{
			"kty": "RSA", "alg": "RS256", "use": "sig", "kid": "k",
			"n": base64.RawURLEncoding.EncodeToString(signingKey.N.Bytes()),
			"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(signingKey.E)).Bytes()),
		}}})
	case "/authorize":
		q := r.URL.Query()
		i.nonce, i.challenge, i.scope = q.Get("nonce"), q.Get("code_challenge"), q.Get("scope")
		if q.Get("code_challenge_method") != "S256" || q.Get("response_type") != "code" {
			http.Error(w, "want a code flow with PKCE", http.StatusBadRequest)
			return
		}
		back := url.Values{"code": {testCode}, "state": {q.Get("state")}}
		for k, v := range i.callback {
			back.Set(k, v)
		}
		http.Redirect(w, r, q.Get("redirect_uri")+"?"+back.Encode(), http.StatusFound)
	case "/token":
		_, secret, _ := r.BasicAuth()
		sum := sha256.Sum256([]byte(r.FormValue("code_verifier")))
		if i.tokenErr != "" || secret != i.secret || r.FormValue("code") != testCode ||
			base64.RawURLEncoding.EncodeToString(sum[:]) != i.challenge {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, i.tokenErr)
			return
		}
		claims := map[string]any{
			"iss": i.URL, "aud": testClientID, "sub": "1", "nonce": i.nonce,
			"iat": time.Now().Unix(), "exp": time.Now().Add(time.Hour).Unix(),
		}
		for k, v := range i.claims {
			if claims[k] = v; v == nil {
				delete(claims, k)
			}
		}
		token := signJWT(i.key, claims)
		i.tokens = append(i.tokens, token)
		reply(map[string]string{"access_token": "access-token-value", "token_type": "Bearer", "id_token": token})
	default:
		http.NotFound(w, r)
	}
}

func signJWT(key *rsa.PrivateKey, claims map[string]any) string {
	payload, _ := json.Marshal(claims)
	enc := base64.RawURLEncoding.EncodeToString
	signed := enc([]byte(`{"alg":"RS256","kid":"k"}`)) + "." + enc(payload)
	sum := sha256.Sum256([]byte(signed))
	sig, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, sum[:])
	if err != nil {
		panic(err)
	}
	return signed + "." + enc(sig)
}

// oidcApp is KubeLynx's sign-in in front of a handler that says who is there.
type oidcApp struct {
	*httptest.Server
	auth *oidcAuth
	logs *bytes.Buffer
}

func newOIDCApp(t *testing.T, issuerURL string, change func(*OIDCConfig)) *oidcApp {
	t.Helper()
	logs := &bytes.Buffer{}
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(previous) })

	srv := httptest.NewUnstartedServer(nil)
	c := oidcConfig(t, issuerURL)
	c.PublicURL = "http://" + srv.Listener.Addr().String()
	if change != nil {
		change(&c)
	}
	auth, err := NewAuthenticator(ModeOIDC, ProxyConfig{}, c)
	if err != nil {
		t.Fatalf("NewAuthenticator: %v", err)
	}
	gate, err := NewGate(ModeOIDC, auth, nil)
	if err != nil {
		t.Fatalf("NewGate: %v", err)
	}
	mux := http.NewServeMux()
	mux.Handle("/auth/", gate.SignInHandler())
	mux.Handle("/api/", gate.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, FromContext(r.Context()).User)
	})))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "the UI") })
	srv.Config.Handler = mux
	srv.Start()
	t.Cleanup(srv.Close)
	return &oidcApp{srv, auth.(*oidcAuth), logs}
}

func oidcConfig(t *testing.T, issuerURL string) OIDCConfig {
	t.Helper()
	secret := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(secret, []byte(testSecret+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return OIDCConfig{
		IssuerURL: issuerURL, ClientID: testClientID, ClientSecretFile: secret, PublicURL: "https://kubelynx.example.com",
		Scopes: []string{"openid", "email"}, UsernameClaim: DefaultOIDCUsernameClaim, GroupsClaim: DefaultOIDCGroupsClaim,
		SessionLifetime: DefaultOIDCSessionLifetime,
	}
}

func browser(t *testing.T) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return &http.Client{Jar: jar}
}

// fetch returns the response's status, body and final address.
func fetch(t *testing.T, c *http.Client, method, target string) (int, string, *url.URL) {
	t.Helper()
	req, err := http.NewRequest(method, target, nil)
	if err != nil {
		t.Fatal(err)
	}
	res, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, string(body), res.Request.URL
}

func whoami(t *testing.T, app *oidcApp, c *http.Client) string {
	t.Helper()
	code, body, _ := fetch(t, c, http.MethodGet, app.URL+"/api/me")
	if code == http.StatusUnauthorized {
		return ""
	}
	return body
}

func TestOIDC_SignsInAndReturnsToTheLink(t *testing.T) {
	idp := newIssuer(t, httptest.NewServer)
	app := newOIDCApp(t, idp.URL, nil)
	c := browser(t)

	res, err := c.Get(app.URL + "/api/me")
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized || res.Header.Get("KubeLynx-Sign-In") != "oidc" {
		t.Errorf("signed out: status %d, KubeLynx-Sign-In %q", res.StatusCode, res.Header.Get("KubeLynx-Sign-In"))
	}
	if strings.Contains(app.logs.String(), "level=WARN msg=\"sign-in refused\"") {
		t.Errorf("a first visit isn't worth a warning: %s", app.logs)
	}

	link := "/?namespace=shop,data&workload=shop%2Fcart#x"
	code, body, at := fetch(t, c, http.MethodGet, app.URL+"/auth/login?return="+url.QueryEscape(link))
	if code != http.StatusOK || body != "the UI" || at.String() != app.URL+link {
		t.Fatalf("signing in ended at %s with %d: %s", at, code, body)
	}
	if got := whoami(t, app, c); got != "ana@example.com" {
		t.Errorf("signed in as %q", got)
	}
	if got := whoami(t, app, browser(t)); got != "" {
		t.Errorf("another browser is signed in as %q", got)
	}
	if idp.scope != "openid email" {
		t.Errorf("scope = %q", idp.scope)
	}

	jarURL, _ := url.Parse(app.URL)
	cookies := c.Jar.Cookies(jarURL)
	if len(cookies) != 1 || cookies[0].Name != "kubelynx-session" {
		t.Fatalf("cookies left = %v, want only the session", cookies)
	}
	for _, secret := range append(idp.tokens, testSecret, testCode, "access-token-value", cookies[0].Value, idp.nonce) {
		if strings.Contains(app.logs.String(), secret) {
			t.Errorf("the log holds %q: %s", secret, app.logs)
		}
	}
	for _, token := range idp.tokens {
		if strings.Contains(cookies[0].Value, token) {
			t.Error("the browser got the ID token")
		}
	}
}

func TestOIDC_RefusesBadSignIns(t *testing.T) {
	for name, tc := range map[string]struct {
		spoil  func(*issuer)
		status int
		reason string // in the log
	}{
		"wrong issuer":         {func(i *issuer) { i.claims["iss"] = "https://evil.example.com" }, 502, "different provider"},
		"wrong audience":       {func(i *issuer) { i.claims["aud"] = "another-app" }, 502, "expected audience"},
		"wrong nonce":          {func(i *issuer) { i.claims["nonce"] = "replayed" }, 502, "nonce is wrong"},
		"no nonce":             {func(i *issuer) { i.claims["nonce"] = nil }, 502, "nonce is wrong"},
		"expired token":        {func(i *issuer) { i.claims["exp"] = time.Now().Add(-time.Minute).Unix() }, 502, "token is expired"},
		"bad signature":        {func(i *issuer) { i.key = otherKey }, 502, "failed to verify signature"},
		"wrong state":          {func(i *issuer) { i.callback = map[string]string{"state": "someone-elses"} }, 400, "no sign-in with that state"},
		"no state":             {func(i *issuer) { i.callback = map[string]string{"state": ""} }, 400, "no sign-in with that state"},
		"no code":              {func(i *issuer) { i.callback = map[string]string{"code": ""} }, 502, "sent no code"},
		"wrong code":           {func(i *issuer) { i.callback = map[string]string{"code": "guessed"} }, 502, "refused the code"},
		"wrong client secret":  {func(i *issuer) { i.secret = "rotated" }, 502, "refused the code or the client secret"},
		"cancelled":            {func(i *issuer) { i.callback = map[string]string{"error": "access_denied"} }, 403, "access_denied"},
		"provider error":       {func(i *issuer) { i.callback = map[string]string{"error": "server_error"} }, 502, "server_error"},
		"no email":             {func(i *issuer) { i.claims["email"] = nil }, 502, `no \"email\" claim`},
		"empty email":          {func(i *issuer) { i.claims["email"] = " " }, 502, `no \"email\" claim`},
		"unverified email":     {func(i *issuer) { i.claims["email_verified"] = false }, 403, "hasn't verified"},
		"email_verified is no": {func(i *issuer) { i.claims["email_verified"] = "no" }, 403, "hasn't verified"},
		"secret in the answer": {func(i *issuer) {
			i.tokenErr = `{"error":"invalid_client","error_description":"bad ` + testSecret + ` for ` + testCode + `"}`
		}, 502, "bad [secret] for [code]"},
	} {
		t.Run(name, func(t *testing.T) {
			idp := newIssuer(t, httptest.NewServer)
			tc.spoil(idp)
			app := newOIDCApp(t, idp.URL, nil)
			c := browser(t)
			code, body, _ := fetch(t, c, http.MethodGet, app.URL+"/auth/login?return=/x")
			if code != tc.status || !strings.Contains(body, "Try again") {
				t.Errorf("status = %d, want %d: %s", code, tc.status, body)
			}
			if got := whoami(t, app, c); got != "" {
				t.Errorf("signed in as %q", got)
			}
			if !strings.Contains(app.logs.String(), tc.reason) {
				t.Errorf("the log doesn't say %q: %s", tc.reason, app.logs)
			}
			for _, secret := range append(idp.tokens, testSecret, testCode) {
				if strings.Contains(app.logs.String(), secret) || strings.Contains(body, secret) {
					t.Errorf("the log or the page holds %q", secret)
				}
			}
		})
	}
}

func TestOIDC_CallbackOnlyInTheBrowserThatStarted(t *testing.T) {
	idp := newIssuer(t, httptest.NewServer)
	app := newOIDCApp(t, idp.URL, nil)
	attacker := browser(t)
	var callback string
	attacker.CheckRedirect = func(req *http.Request, _ []*http.Request) error {
		if req.URL.Path == callbackPath {
			callback = req.URL.String()
			return http.ErrUseLastResponse
		}
		return nil
	}
	fetch(t, attacker, http.MethodGet, app.URL+"/auth/login")

	victim := browser(t)
	if code, _, _ := fetch(t, victim, http.MethodGet, callback); code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", code)
	}
	if got := whoami(t, app, victim); got != "" {
		t.Errorf("the victim is signed in as %q", got)
	}
}

func TestOIDC_TabsSignInAtTheSameTime(t *testing.T) {
	idp := newIssuer(t, httptest.NewServer)
	app := newOIDCApp(t, idp.URL, nil)
	c := browser(t)
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	jarURL, _ := url.Parse(app.URL)
	var states []string
	for range 2 * maxLogins {
		fetch(t, c, http.MethodGet, app.URL+"/auth/login")
		cookies := c.Jar.Cookies(jarURL)
		if len(cookies) > maxLogins {
			t.Fatalf("%d unfinished sign-ins kept, want at most %d", len(cookies), maxLogins)
		}
		value, _ := base64.RawURLEncoding.DecodeString(cookies[len(cookies)-1].Value)
		var l login
		if err := json.Unmarshal(value, &l); err != nil {
			t.Fatal(err)
		}
		states = append(states, l.State)
	}
	// The second to last is still good, though a newer tab started.
	r := httptest.NewRequest(http.MethodGet, callbackPath, nil)
	for _, cookie := range c.Jar.Cookies(jarURL) {
		r.AddCookie(cookie)
	}
	if _, ok := app.auth.startedLogin(r, states[len(states)-2]); !ok {
		t.Error("a second tab broke the first one's sign-in")
	}
}

func TestSafeReturn(t *testing.T) {
	for raw, want := range map[string]string{
		"/":                             "/",
		"/?namespace=shop&flow=a%2Fb#x": "/?namespace=shop&flow=a%2Fb#x",
		"":                              "/",
		"https://evil.example.com/":     "/",
		"//evil.example.com":            "/",
		"/\\evil.example.com":           "/",
		"/\t/evil.example.com":          "/",
		"\\\\evil.example.com":          "/",
		"evil.example.com":              "/",
		"javascript:alert(1)":           "/",
		"/%zz":                          "/",
		"/auth/login":                   "/",
		"/" + strings.Repeat("a", 3000): "/",
	} {
		if got := safeReturn(raw); got != want {
			t.Errorf("safeReturn(%q) = %q, want %q", raw, got, want)
		}
	}

	idp := newIssuer(t, httptest.NewServer)
	app := newOIDCApp(t, idp.URL, nil)
	_, _, at := fetch(t, browser(t), http.MethodGet, app.URL+"/auth/login?return="+url.QueryEscape("//evil.example.com/"))
	if at.String() != app.URL+"/" {
		t.Errorf("ended at %s", at)
	}
}

func TestOIDC_SignOut(t *testing.T) {
	idp := newIssuer(t, httptest.NewServer)
	app := newOIDCApp(t, idp.URL, nil)
	c := browser(t)
	fetch(t, c, http.MethodGet, app.URL+"/auth/login")
	jarURL, _ := url.Parse(app.URL)
	old := c.Jar.Cookies(jarURL)

	req, _ := http.NewRequest(http.MethodPost, app.URL+logoutPath, nil)
	req.Header.Set("Sec-Fetch-Site", "same-site")
	res, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusForbidden || whoami(t, app, c) == "" {
		t.Errorf("another site signed the user out (%d)", res.StatusCode)
	}
	if code, _, _ := fetch(t, c, http.MethodGet, app.URL+logoutPath); code != http.StatusMethodNotAllowed {
		t.Errorf("GET %s = %d, want 405", logoutPath, code)
	}

	if code, _, _ := fetch(t, c, http.MethodPost, app.URL+logoutPath); code != http.StatusNoContent {
		t.Errorf("signing out = %d", code)
	}
	if left := c.Jar.Cookies(jarURL); len(left) != 0 {
		t.Errorf("cookies left: %v", left)
	}
	c.Jar.SetCookies(jarURL, old)
	if got := whoami(t, app, c); got != "" {
		t.Errorf("the old cookie still signs in %q", got)
	}
}

func TestOIDC_ProviderDownAtFirst(t *testing.T) {
	idp := newIssuer(t, httptest.NewServer)
	idp.down = true
	app := newOIDCApp(t, idp.URL, nil)
	c := browser(t)
	for range 3 {
		code, body, _ := fetch(t, c, http.MethodGet, app.URL+"/auth/login?return=/x")
		if code != http.StatusBadGateway || !strings.Contains(body, "available right now") || !strings.Contains(body, "return=%2Fx") {
			t.Errorf("status = %d: %s", code, body)
		}
	}
	if idp.hits != 1 {
		t.Errorf("%d requests to a provider that is down, want 1", idp.hits)
	}

	idp.mu.Lock()
	idp.down = false
	idp.mu.Unlock()
	app.auth.failureAt = time.Now().Add(-discoveryRetry)
	fetch(t, c, http.MethodGet, app.URL+"/auth/login")
	if got := whoami(t, app, c); got != "ana@example.com" {
		t.Errorf("signed in as %q once the provider is back", got)
	}
}

func TestOIDC_CookiesOverHTTPS(t *testing.T) {
	idp := newIssuer(t, httptest.NewServer)
	app := newOIDCApp(t, idp.URL, func(c *OIDCConfig) { c.PublicURL = "https://kubelynx.example.com/" })
	rec := httptest.NewRecorder()
	app.auth.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, loginPath, nil))
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("cookies = %v", cookies)
	}
	if c := cookies[0]; !c.Secure || !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || c.Path != "/" || !strings.HasPrefix(c.Name, "__Host-") {
		t.Errorf("cookie = %s", c)
	}
	target, err := url.Parse(rec.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	if got := target.Query().Get("redirect_uri"); got != "https://kubelynx.example.com/auth/callback" {
		t.Errorf("redirect_uri = %q", got)
	}
	if strings.Contains(target.String(), testSecret) {
		t.Error("the browser got the client secret")
	}
}

func TestOIDC_PrivateCA(t *testing.T) {
	idp := newIssuer(t, httptest.NewTLSServer)
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: idp.Certificate().Raw}), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := newOIDCApp(t, idp.URL, nil).auth.discover(); err == nil || !strings.Contains(err.Error(), "certificate") {
		t.Errorf("without the CA: %v", err)
	}
	app := newOIDCApp(t, idp.URL, func(c *OIDCConfig) { c.CAFile = ca })
	if _, err := app.auth.discover(); err != nil {
		t.Errorf("with the CA: %v", err)
	}

	idp.discovery = map[string]string{"token_endpoint": "http://127.0.0.1/token"}
	app = newOIDCApp(t, idp.URL, func(c *OIDCConfig) { c.CAFile = ca })
	if _, err := app.auth.discover(); err == nil || !strings.Contains(err.Error(), "token_endpoint isn't https") {
		t.Errorf("a plain http token endpoint: %v", err)
	}
}

func TestOIDC_IssuerSchemeInCapitals(t *testing.T) {
	idp := newIssuer(t, httptest.NewTLSServer)
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: idp.Certificate().Raw}), 0o600); err != nil {
		t.Fatal(err)
	}
	shouting := strings.Replace(idp.URL, "https:", "HTTPS:", 1)
	idp.discovery = map[string]string{"issuer": shouting, "token_endpoint": "http://127.0.0.1/token"}
	app := newOIDCApp(t, shouting, func(c *OIDCConfig) { c.CAFile = ca })
	if _, err := app.auth.discover(); err == nil || !strings.Contains(err.Error(), "token_endpoint isn't https") {
		t.Errorf("a plain http token endpoint: %v", err)
	}
}

func TestOIDC_WarnsOnceAboutUnverifiableEmails(t *testing.T) {
	idp := newIssuer(t, httptest.NewServer)
	app := newOIDCApp(t, idp.URL, nil)
	const warning = "doesn't say whether it verified"
	idp.claims["email_verified"] = true
	fetch(t, browser(t), http.MethodGet, app.URL+"/auth/login")
	if strings.Contains(app.logs.String(), warning) {
		t.Errorf("warned about a verified email: %s", app.logs)
	}
	idp.claims["email_verified"] = nil
	for range 2 {
		fetch(t, browser(t), http.MethodGet, app.URL+"/auth/login")
	}
	if got := strings.Count(app.logs.String(), warning); got != 1 {
		t.Errorf("warned %d times, want 1: %s", got, app.logs)
	}
}

func TestOIDC_SecretRotates(t *testing.T) {
	idp := newIssuer(t, httptest.NewServer)
	app := newOIDCApp(t, idp.URL, nil)
	idp.secret = "rotated"
	if err := os.WriteFile(app.auth.config.ClientSecretFile, []byte("rotated"), 0o600); err != nil {
		t.Fatal(err)
	}
	c := browser(t)
	fetch(t, c, http.MethodGet, app.URL+"/auth/login")
	if got := whoami(t, app, c); got == "" {
		t.Errorf("the new secret isn't used: %s", app.logs)
	}
}

func TestOIDC_ClaimsToUser(t *testing.T) {
	app := newOIDCApp(t, "https://idp.example.com", nil)
	app.auth.warnUnverifiable.Do(func() {}) // has its own test
	for name, tc := range map[string]struct {
		claims string
		groups []string
		logged string
	}{
		"groups":                {`{"email":"ana@example.com","groups":["a","b, c"]}`, []string{"a", "b, c"}, ""},
		"verified":              {`{"email":"ana@example.com","email_verified":"true","groups":["a"]}`, []string{"a"}, ""},
		"one group":             {`{"email":"ana@example.com","groups":"a"}`, []string{"a"}, ""},
		"no groups":             {`{"email":"ana@example.com"}`, nil, ""},
		"Entra, too many":       {`{"email":"ana@example.com","_claim_names":{"groups":"src1"}}`, nil, "too many groups"},
		"Entra, too many, flag": {`{"email":"ana@example.com","hasgroups":true}`, nil, "too many groups"},
		"not a list of names":   {`{"email":"ana@example.com","groups":[{"id":1}]}`, nil, "isn't a list of names"},
	} {
		t.Run(name, func(t *testing.T) {
			app.logs.Reset()
			var claims map[string]json.RawMessage
			if err := json.Unmarshal([]byte(tc.claims), &claims); err != nil {
				t.Fatal(err)
			}
			user, err := app.auth.user(claims)
			if err != nil {
				t.Fatal(err)
			}
			if user.Name != "ana@example.com" || !slices.Equal(user.Groups, tc.groups) {
				t.Errorf("user = %+v, want groups %q", user, tc.groups)
			}
			if got := app.logs.String(); (got == "") != (tc.logged == "") || !strings.Contains(got, tc.logged) {
				t.Errorf("logged %q, want %q", got, tc.logged)
			}
		})
	}
}

func TestSessions(t *testing.T) {
	now := time.Now()
	s := newSessions(time.Hour)
	s.now = func() time.Time { return now }
	s.max = 2

	first := s.create(User{Name: "first"})
	now = now.Add(time.Minute)
	second := s.create(User{Name: "second"})
	third := s.create(User{Name: "third"})
	if _, ok := s.user(first); ok || len(s.byID) != 2 {
		t.Errorf("the oldest session should make room, %d kept", len(s.byID))
	}
	if user, ok := s.user(second); !ok || user.Name != "second" {
		t.Errorf("second = %+v, %t", user, ok)
	}
	now = now.Add(time.Hour)
	if _, ok := s.user(third); ok {
		t.Error("a session outlived its lifetime")
	}
	if _, ok := s.user(""); ok {
		t.Error("no ID is a session")
	}
}

func TestOIDC_RefusesBadSettings(t *testing.T) {
	empty := filepath.Join(t.TempDir(), "empty")
	if err := os.WriteFile(empty, []byte("\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for want, change := range map[string]func(*OIDCConfig){
		"needs the issuer URL":   func(c *OIDCConfig) { c.IssuerURL = "" },
		"issuer URL must start":  func(c *OIDCConfig) { c.IssuerURL = "idp.example.com" },
		"issuer URL must not":    func(c *OIDCConfig) { c.IssuerURL = "https://u:p@idp.example.com" },
		"needs the public URL":   func(c *OIDCConfig) { c.PublicURL = "" },
		"must not have a path":   func(c *OIDCConfig) { c.PublicURL = "https://example.com/kubelynx" },
		"needs a client ID":      func(c *OIDCConfig) { c.ClientID = "" },
		"client secret file":     func(c *OIDCConfig) { c.ClientSecretFile = "" },
		"reading the client":     func(c *OIDCConfig) { c.ClientSecretFile = "/does/not/exist" },
		"is empty":               func(c *OIDCConfig) { c.ClientSecretFile = empty },
		`must include "openid"`:  func(c *OIDCConfig) { c.Scopes = []string{"email"} },
		"needs a username claim": func(c *OIDCConfig) { c.UsernameClaim = "" },
		"at least 1m":            func(c *OIDCConfig) { c.SessionLifetime = 0 },
		"holds no PEM":           func(c *OIDCConfig) { c.CAFile = empty },
	} {
		c := oidcConfig(t, "https://idp.example.com")
		change(&c)
		if auth, err := NewAuthenticator(ModeOIDC, ProxyConfig{}, c); auth != nil || err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("err = %v, want %q", err, want)
		} else if strings.Contains(err.Error(), "u:p") {
			t.Errorf("the error holds a password: %v", err)
		}
	}
}

func TestSignInHandler_OnlyWithOIDC(t *testing.T) {
	proxy := mustProxy(t, proxyConfig("10.0.0.5/32"))
	for mode, auth := range map[string]Authenticator{ModeNone: nil, ModeProxy: proxy} {
		gate, err := NewGate(mode, auth, nil)
		if err != nil {
			t.Fatal(err)
		}
		if gate.SignInHandler() != nil {
			t.Errorf("mode %s serves /auth/", mode)
		}
	}
}
