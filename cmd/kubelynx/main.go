// Command kubelynx runs KubeLynx's backend: it queries Prometheus for
// Beyla's network flow telemetry and serves it over /api/topology.
package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/rafaelpissolatto/kubelynx/internal/access"
	"github.com/rafaelpissolatto/kubelynx/internal/api"
	"github.com/rafaelpissolatto/kubelynx/internal/promclient"
	"github.com/rafaelpissolatto/kubelynx/internal/topology"
	"github.com/rafaelpissolatto/kubelynx/web"
)

// flowSeriesCheckInterval is how often the -flow-series-budget checker
// counts Beyla flow series; series counts change over hours, not seconds.
const flowSeriesCheckInterval = 5 * time.Minute

func main() {
	var (
		listenAddr                = flag.String("listen-addr", ":8080", "address to serve the KubeLynx API on")
		promURL                   = flag.String("prometheus-url", "http://localhost:9090", "base URL of the Prometheus server to query")
		promBearerTokenFile       = flag.String("prometheus-bearer-token-file", "", `path to a file containing a bearer token sent as "Authorization: Bearer <token>" on every Prometheus request; re-read on each request so rotated Kubernetes Secrets apply without a restart; omit for an unauthenticated Prometheus`)
		promBasicAuthUsername     = flag.String("prometheus-basic-auth-username", "", "username for HTTP Basic auth to Prometheus; requires -prometheus-basic-auth-password-file; can't be combined with -prometheus-bearer-token-file or credentials in -prometheus-url")
		promBasicAuthPasswordFile = flag.String("prometheus-basic-auth-password-file", "", "path to a file containing the HTTP Basic auth password for Prometheus (surrounding whitespace trimmed); re-read on each request so rotated Kubernetes Secrets apply without a restart; requires -prometheus-basic-auth-username")
		protocolPortsFile         = flag.String("protocol-ports-file", "", `path to a JSON file overriding the default HTTP/gRPC port classification used by the protocol filter, e.g. {"http":["8081"],"grpc":["50052"]}; omit to use the built-in defaults`)
		tcpPortAllowlistFile      = flag.String("tcp-port-allowlist-file", "", `path to a JSON file overriding the default TCP "known ports" allow-list used to bound port cardinality, e.g. {"tcp":["80","443","8080"]}; TCP ports outside this list (and UDP ports other than 53/DNS) are aggregated into a single "multiple" flow instead of one per port; omit to use the built-in defaults`)
		refreshInterval           = flag.Duration("refresh-interval", 15*time.Second, "how often the UI polls /api/topology; served to the frontend via /api/config (a ?refreshInterval=<ms> URL param still overrides it)")
		namespaceWarnThreshold    = flag.Int("namespace-warn-threshold", 6, "how many namespaces from different prefix groups (the part before the first \"-\"), or \"All namespaces\" on a cluster with at least this many, the UI's namespace picker accepts before showing a non-blocking \"may render slowly\" warning; served to the frontend via /api/config; 0 disables the warning")
		errorWarnPercent          = flag.Float64("error-warn-percent", 1, "error percentage (5xx, failed gRPC calls and missing responses, as a share of the request rate) at or above which the UI marks an Istio HTTP/gRPC edge as a warning; served to the frontend via /api/config; must be above 0 and at most -error-critical-percent")
		errorCriticalPercent      = flag.Float64("error-critical-percent", 5, "error percentage at or above which the UI marks an Istio HTTP/gRPC edge as critical; served to the frontend via /api/config; at most 100")
		flowSeriesBudget          = flag.Int("flow-series-budget", 1000, "log a warning when beyla_network_flow_bytes_total holds more than this many series, the sign that the recommended Beyla cardinality profile isn't applied (see docs/operations/beyla-cardinality.md); checked at startup and every 5m, logged only when the count crosses the budget; 0 disables the check")
		authMode                  = flag.String("auth-mode", access.ModeNone, "how users sign in: \"none\" (no sign-in: anyone who can reach KubeLynx sees everything), \"proxy\" (a login proxy in front of KubeLynx says who the user is, in request headers) or \"oidc\" (KubeLynx signs users in with an OpenID Connect identity provider)")
		authTrustedProxies        = flag.String("auth-trusted-proxies", "", "comma-separated CIDRs the login proxy connects from, e.g. 10.0.0.5/32; required by -auth-mode proxy. Anyone who can connect from one of them can claim to be any user, so keep it narrow and pair it with a NetworkPolicy")
		authUserHeader            = flag.String("auth-user-header", access.DefaultUserHeader, "header holding the user's name, with -auth-mode proxy")
		authEmailHeader           = flag.String("auth-email-header", access.DefaultEmailHeader, "header holding the user's email, with -auth-mode proxy; empty to not read one")
		authGroupsHeader          = flag.String("auth-groups-header", access.DefaultGroupsHeader, "header holding the user's groups, comma-separated, with -auth-mode proxy; empty to not read one")
		oidcIssuerURL             = flag.String("auth-oidc-issuer-url", "", "the identity provider's issuer URL, exactly as it names itself, with -auth-mode oidc; both browsers and KubeLynx connect to it")
		oidcClientID              = flag.String("auth-oidc-client-id", "", "client ID KubeLynx is registered under, with -auth-mode oidc")
		oidcClientSecretFile      = flag.String("auth-oidc-client-secret-file", "", "path to a file containing the client secret (surrounding whitespace trimmed); re-read on each sign-in so rotated Kubernetes Secrets apply without a restart")
		oidcPublicURL             = flag.String("auth-oidc-public-url", "", "address users open KubeLynx at, e.g. https://kubelynx.example.com; register <address>/auth/callback as the redirect URI")
		oidcScopes                = flag.String("auth-oidc-scopes", access.DefaultOIDCScopes, "comma-separated scopes to ask for; Dex and some others also need \"groups\"")
		oidcUsernameClaim         = flag.String("auth-oidc-username-claim", access.DefaultOIDCUsernameClaim, "ID token claim that names the user in access rules")
		oidcGroupsClaim           = flag.String("auth-oidc-groups-claim", access.DefaultOIDCGroupsClaim, "ID token claim holding the user's groups; empty to not read one")
		oidcSessionLifetime       = flag.Duration("auth-oidc-session-lifetime", access.DefaultOIDCSessionLifetime, "how long users stay signed in; a change to their groups applies at the next sign-in")
		oidcCAFile                = flag.String("auth-oidc-ca-file", "", "path to a PEM file of certificates to trust for the identity provider, on top of the system's; read once at startup")
		accessRulesFile           = flag.String("access-rules-file", "", "path to a JSON file saying which namespaces each team may see and who sees everything (see docs/configuration.md); needs an -auth-mode other than \"none\"; omit to leave access rules off")
		logLevel                  = flag.String("log-level", "info", "lowest level of message to log: \"debug\", \"info\", \"warn\" or \"error\"; read once at startup")
	)
	flag.Parse()

	level, err := parseLogLevel(*logLevel)
	if err != nil {
		slog.Error("invalid log level; must be debug, info, warn or error", "log_level", *logLevel)
		os.Exit(1)
	}
	// Changes the level of the default logger only, so the format stays as is.
	slog.SetLogLoggerLevel(level)

	// /api/config reports whole milliseconds, so anything shorter would reach
	// the UI as 0 and be silently ignored.
	if *refreshInterval < time.Millisecond {
		slog.Error("invalid refresh interval", "refresh_interval", *refreshInterval)
		os.Exit(1)
	}
	if *namespaceWarnThreshold < 0 {
		slog.Error("invalid namespace warn threshold; must be 0 (off) or positive", "namespace_warn_threshold", *namespaceWarnThreshold)
		os.Exit(1)
	}
	errorThresholds := api.ErrorThresholds{WarnPercent: *errorWarnPercent, CriticalPercent: *errorCriticalPercent}
	if err := errorThresholds.Validate(); err != nil {
		slog.Error("invalid error thresholds", "error", err)
		os.Exit(1)
	}
	if *flowSeriesBudget < 0 {
		slog.Error("invalid flow series budget; must be 0 (off) or positive", "flow_series_budget", *flowSeriesBudget)
		os.Exit(1)
	}

	prom, err := promclient.New(promclient.Options{
		URL:                   *promURL,
		BearerTokenFile:       *promBearerTokenFile,
		BasicAuthUsername:     *promBasicAuthUsername,
		BasicAuthPasswordFile: *promBasicAuthPasswordFile,
	})
	if err != nil {
		slog.Error("creating prometheus client", "error", err)
		os.Exit(1)
	}

	protocolClasses, err := topology.LoadProtocolClasses(*protocolPortsFile)
	if err != nil {
		slog.Error("loading protocol classes", "error", err)
		os.Exit(1)
	}

	portCardinality, err := topology.LoadPortCardinality(*tcpPortAllowlistFile)
	if err != nil {
		slog.Error("loading port cardinality allow-list", "error", err)
		os.Exit(1)
	}

	accessRules, err := access.LoadRules(*accessRulesFile)
	if err != nil {
		slog.Error("loading access rules", "error", err)
		os.Exit(1)
	}
	authenticator, err := access.NewAuthenticator(*authMode, access.ProxyConfig{
		TrustedProxies: splitList(*authTrustedProxies),
		UserHeader:     *authUserHeader,
		EmailHeader:    *authEmailHeader,
		GroupsHeader:   *authGroupsHeader,
	}, access.OIDCConfig{
		IssuerURL:        *oidcIssuerURL,
		ClientID:         *oidcClientID,
		ClientSecretFile: *oidcClientSecretFile,
		PublicURL:        *oidcPublicURL,
		Scopes:           splitList(*oidcScopes),
		UsernameClaim:    *oidcUsernameClaim,
		GroupsClaim:      *oidcGroupsClaim,
		SessionLifetime:  *oidcSessionLifetime,
		CAFile:           *oidcCAFile,
	})
	if err != nil {
		slog.Error("invalid sign-in configuration", "auth_mode", *authMode, "error", err)
		os.Exit(1)
	}
	if *authMode == access.ModeNone && (*authTrustedProxies != "" || *oidcIssuerURL != "") {
		slog.Warn("sign-in is configured but off: anyone who can reach KubeLynx sees everything", "auth_mode", *authMode)
	}
	if idp, ok := authenticator.(interface{ CheckProvider() }); ok {
		// Not waited for: KubeLynx starts even when the provider is down.
		go idp.CheckProvider()
	}
	gate, err := access.NewGate(*authMode, authenticator, accessRules)
	if err != nil {
		slog.Error("invalid access configuration", "error", err)
		os.Exit(1)
	}

	// Runs independently of HTTP traffic so the warning reaches pod logs
	// whether or not anyone has the UI open (#64).
	if *flowSeriesBudget > 0 {
		budget := &topology.FlowSeriesBudget{API: prom, Budget: *flowSeriesBudget, Logger: slog.Default()}
		go budget.Run(context.Background(), flowSeriesCheckInterval)
	}

	assets, uiEmbedded := web.Assets()
	handler := api.NewHandler(api.Config{
		Prometheus:             prom,
		ProtocolClasses:        protocolClasses,
		PortCardinality:        portCardinality,
		RefreshInterval:        *refreshInterval,
		NamespaceWarnThreshold: *namespaceWarnThreshold,
		ErrorThresholds:        errorThresholds,
	}, gate, api.UIHandler(assets, uiEmbedded))

	slog.Info("kubelynx listening", "addr", *listenAddr, "prometheus", prom.RedactedURL(), "prometheus_auth", prom.AuthMode(),
		"refresh_interval", *refreshInterval, "namespace_warn_threshold", *namespaceWarnThreshold,
		"error_warn_percent", *errorWarnPercent, "error_critical_percent", *errorCriticalPercent, "flow_series_budget", *flowSeriesBudget, "auth_mode", *authMode, "access_rules", accessRules != nil, "ui_embedded", uiEmbedded)
	// ReadHeaderTimeout bounds slow-header (Slowloris) clients. No
	// WriteTimeout: /api/topology waits on Prometheus, which can be slow.
	srv := &http.Server{
		Addr:              *listenAddr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	if err := srv.ListenAndServe(); err != nil {
		slog.Error("server exited", "error", err)
		os.Exit(1)
	}
}

// parseLogLevel parses a -log-level value. Unlike slog.Level.UnmarshalText,
// it takes only the four names the chart accepts, not "DEBUG" or "info+2".
func parseLogLevel(value string) (slog.Level, error) {
	switch value {
	case "debug":
		return slog.LevelDebug, nil
	case "info":
		return slog.LevelInfo, nil
	case "warn":
		return slog.LevelWarn, nil
	case "error":
		return slog.LevelError, nil
	}
	return 0, fmt.Errorf("unknown log level %q", value)
}

// splitList splits a comma-separated flag value, dropping empty entries.
func splitList(value string) []string {
	var out []string
	for item := range strings.SplitSeq(value, ",") {
		if item = strings.TrimSpace(item); item != "" {
			out = append(out, item)
		}
	}
	return out
}
