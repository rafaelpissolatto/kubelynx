# Configuration

KubeLynx is configured with command-line flags. The Helm chart sets them from its values: the [chart values reference](../charts/kubelynx/README.md) is generated from `values.yaml` and lists every value with its default.

## Backend flags

| Flag | Default | Description |
| --- | --- | --- |
| `-listen-addr` | `:8080` | Address to serve the API on |
| `-prometheus-url` | `http://localhost:9090` | Base URL of the Prometheus server to query |
| `-refresh-interval` | `15s` | How often the UI polls for fresh topology. A `?refreshInterval=<ms>` [URL parameter](#url-parameters) overrides it per browser tab |
| `-namespace-warn-threshold` | `6` | When the namespace picker shows a non-blocking "large graphs may render slowly" warning: at this many namespaces from different prefix groups (the part before the first `-`), or "All namespaces" on a cluster with at least this many. `0` turns it off. Selections are never capped |
| `-error-warn-percent` | `1` | Error percentage (5xx, failed gRPC calls and missing responses, as a share of an edge's request rate) at or above which the UI marks an Istio HTTP/gRPC edge as a warning. Must be above `0` and at most `-error-critical-percent` |
| `-error-critical-percent` | `5` | Error percentage at or above which the UI marks an Istio HTTP/gRPC edge as critical. At most `100` |
| `-flow-series-budget` | `1000` | Logs a warning when `beyla_network_flow_bytes_total` holds more than this many series, a sign the [Beyla cardinality profile](operations/beyla-cardinality.md) isn't applied. Checked at startup and every 5 minutes, independent of UI traffic; logs once when the count goes over and once when it drops back under. `0` turns it off |
| `-log-level` | `info` | Lowest level of message to log: `debug`, `info`, `warn` or `error`, read once at startup. `debug` also logs the network address of requests without a session. `warn` and `error` hide the startup line, with its `prometheus_auth` field. `error` hides warnings, including the one about sign-in being configured but off. Chart value: `logLevel` |
| `-prometheus-bearer-token-file` | none | File containing a bearer token for Prometheus/Thanos/Mimir, sent as `Authorization: Bearer <token>`. Re-read on every request, so a rotated Secret applies without a restart. Omit for no auth. |
| `-prometheus-basic-auth-username` | none | Username for HTTP Basic auth (OpenObserve, Grafana Cloud, a Prometheus behind an auth gateway). Requires `-prometheus-basic-auth-password-file`. Can't be combined with `-prometheus-bearer-token-file` or credentials in `-prometheus-url`. |
| `-prometheus-basic-auth-password-file` | none | File containing the Basic-auth password (surrounding whitespace trimmed). Re-read on every request, so a rotated Secret applies without a restart. Requires `-prometheus-basic-auth-username`. There is deliberately no literal-password flag. |
| `-protocol-ports-file` | built-in defaults | JSON file overriding the HTTP/gRPC port classification, e.g. `{"http":["8081"],"grpc":["50052"]}` |
| `-tcp-port-allowlist-file` | built-in defaults | JSON file overriding the TCP known-ports allowlist, e.g. `{"tcp":["80","443","8080"]}` |
| `-auth-mode` | `none` | How users sign in. `none`: no sign-in, so anyone who can reach KubeLynx sees everything. `proxy`: a login proxy says who the user is, see [Sign-in through a login proxy](#sign-in-through-a-login-proxy). `oidc`: KubeLynx signs users in itself, see [Built-in sign-in](#built-in-sign-in-openid-connect) |
| `-auth-trusted-proxies` | none | Comma-separated CIDRs the login proxy connects from, e.g. `10.0.0.5/32`. Required with `-auth-mode proxy` |
| `-auth-user-header` | `X-Forwarded-User` | Header holding the user's name, with `-auth-mode proxy` |
| `-auth-email-header` | `X-Forwarded-Email` | Header holding the user's email. Empty to not read one |
| `-auth-groups-header` | `X-Forwarded-Groups` | Header holding the user's groups, comma-separated. Empty to not read one |
| `-auth-oidc-issuer-url` | none | The identity provider's issuer URL, exactly as it names itself, trailing slash included. Required with `-auth-mode oidc`, as are the next three |
| `-auth-oidc-client-id` | none | Client ID KubeLynx is registered under |
| `-auth-oidc-client-secret-file` | none | File containing the client secret (surrounding whitespace trimmed). Re-read on every sign-in, so a rotated Secret applies without a restart. There is deliberately no literal-secret flag |
| `-auth-oidc-public-url` | none | Address users open KubeLynx at, without a path. The redirect URI is this plus `/auth/callback` |
| `-auth-oidc-scopes` | `openid,email,profile` | Comma-separated scopes to ask for. Dex and some others only send groups if you add `groups` |
| `-auth-oidc-username-claim` | `email` | ID token claim that names the user in access rules. Choose one that is unique and that users can't change themselves, such as `sub` |
| `-auth-oidc-groups-claim` | `groups` | ID token claim holding the user's groups. Empty to not read one |
| `-auth-oidc-session-lifetime` | `8h` | How long users stay signed in. At least `1m` |
| `-auth-oidc-ca-file` | none | PEM file with the certificate authority of a private identity provider, trusted on top of the system's. Read once, at startup |
| `-access-rules-file` | none | JSON file with the [access rules](#access-rules). Omit to leave them off. Refused at startup when `-auth-mode` is `none` |

## Sign-in through a login proxy

Off by default. With `-auth-mode proxy` (`auth.mode: proxy` in the chart), KubeLynx reads the user from headers that a login proxy such as oauth2-proxy adds. [The install guide](install.md#sign-in-and-team-access) has a worked example.

- **Only trusted addresses count.** A request to `/api/` from anywhere else gets `401`, whatever its headers say. KubeLynx compares the connection's own address, never `X-Forwarded-For`.
- **Anyone who can connect from a trusted address can claim to be any user**, admins included. Always add a NetworkPolicy that lets only the proxy in.
- **The proxy must set or remove every header KubeLynx reads.** A header it leaves alone is whatever the client typed. If yours doesn't send an email or groups, set that header's name to empty.
- **No user header is a `401`,** and so is a repeated user, email or groups header.
- **Groups are split at commas.** A group whose own name contains a comma counts as several groups, so don't let users name groups freely in the identity provider.
- **The UI's files and `/healthz` stay open.** They hold no cluster data.

The log says why a request was refused, and from which address: `sign-in refused reason="the connection isn't from a trusted proxy" remote_addr=…`.

## Built-in sign-in (OpenID Connect)

Off by default. With `-auth-mode oidc` (`auth.mode: oidc` in the chart), KubeLynx sends users to your identity provider and back, with the authorization code flow and PKCE. [The install guide](install.md#built-in-sign-in) has a worked example and notes per provider.

- **Browsers and the pod both reach the issuer URL**, at the same address.
- **The user is one claim** of the ID token, `email` by default. If the token says that email isn't verified, sign-in is refused; if it doesn't say, KubeLynx logs a warning once. No other claim is checked, so don't pick one that users can change themselves, such as a display name.
- **Groups come from the ID token only.** Without a usable groups claim the user counts as being in no group, never as having full access.
- **Sessions live in memory.** A pod restart signs everyone out, and so does an upgrade or a rule change. There can be 2000 at a time; after that the oldest ends.
- **Changes in the identity provider apply at the next sign-in**, so someone removed from a group keeps their access until their session ends. Restart the pod to end every session now.
- **"Sign out" ends the KubeLynx session only.** The identity provider may sign the same user straight back in.
- **It needs a single replica,** which is what the chart runs.

The log says `signed in user=…`, or why not: `sign-in failed reason=…`. It never holds a token, the client secret or a session ID.

## Access rules

Off by default, and they need a sign-in mode. The rules say which namespaces each team may see. Admins see all of them. In the chart, set `auth.access.enabled: true` and the same keys under `auth.access`; the pod restarts when they change.

```json
{
  "admins": {"groups": ["platform-team"], "users": []},
  "teams": [
    {
      "name": "payments",
      "groups": ["payments-devs"],
      "users": ["contractor@example.com"],
      "namespaces": ["payments", "payments-*"]
    }
  ],
  "defaultNamespaces": [],
  "otherNamespaces": "mask"
}
```

- **A user matches** by name, by email, or by any of their groups. oauth2-proxy's user name is often an opaque ID, so list people by email. With `oidc`, the name is whatever `-auth-oidc-username-claim` holds. Someone in several teams sees all of their namespaces combined.
- **`namespaces`** takes exact names, or a prefix ending in `*`. `payments-*` matches `payments-eu`, but not `payments`. `*` on its own is refused: list people who should see everything under `admins`.
- **`defaultNamespaces`** is what a signed-in user in no team sees. Empty means nothing.
- **`otherNamespaces`** is what a team sees when its traffic leaves its namespaces. `mask` (default) shows one "Other namespaces" node; `show` keeps the real name.
- **Mistakes stop startup:** an unknown key, a team listed twice, or a team with no members or no namespaces is an error. The file is read once, at startup.

## URL parameters

The UI keeps the current view in its URL, so you can reload it, bookmark it or send it to someone. **Copy link** in the header copies it. Defaults are left out.

| Parameter | Example | Default | Description |
| --- | --- | --- | --- |
| `namespace` | `shop,payments` | `default` | Namespaces shown, comma-separated. `all` for every namespace |
| `protocol` | `http` | `all` | Protocol filter: `all`, `http`, `grpc` or `tcp` |
| `source` | `istio` | `istio` if only Istio has data, otherwise `beyla` | Telemetry source: `beyla` or `istio`. The UI always writes `istio`, so a link keeps its source if the cluster later gains Beyla |
| `tab` | `overview` | `graph` | Active tab |
| `workload` | `shop/cart` | none | Selected Workload |
| `flow` | `shop/web,shop/cart,http,8080` | none | Selected flow: source, target, protocol, port. Protocol and port are left out when the flow has none. The edge of a collapsed namespace adds the metric as a fifth field |
| `focus` | `2,all` | `1,1` | Focus depth around the selected Workload: callers, then dependencies, each `1`, `2` or `all`. `off` turns focus off |
| `problems` | `1` | off | **Show only problems** |
| `issues` | `erroring` | none | Flows table filtered by an issue count: `erroring` or `plaintext` |
| `refreshInterval` | `5000` | `-refresh-interval` | Polling interval in milliseconds, at least `1000`. Only read, never written by the UI |

- **Back and Forward** step through selections. Other changes update the current history entry.
- **A selected Workload or flow that is out of view** is brought into view when a link is opened, and on Back and Forward. For a flow, that means both ends, zooming out as far as it takes. If it's already in view, the canvas doesn't move.
- **A Workload or flow that isn't in the graph** is dropped with a notice, and the rest of the view opens.
- **Saved preferences** give way to the URL, so everyone who opens a link sees the same thing. A URL with any of these parameters except `refreshInterval` overrides the saved *Show only problems*. The saved focus depth is overridden only when the URL selects a Workload. Opening a link doesn't change what is saved.
- **`namespace=default`** is written out when leaving it off would let a saved *Show only problems* change the view on reload.
- **Not in the URL:** search text, table filter and sorting, zoom, node positions, collapsed namespaces, theme and the other Display options.

## Running the binary against a secured Prometheus

To query a secured Prometheus locally:

```sh
echo -n "$TOKEN" > /tmp/prom-token
go run ./cmd/kubelynx -prometheus-url https://prom.example -prometheus-bearer-token-file /tmp/prom-token
```

For a backend that uses HTTP Basic auth, such as the OpenObserve in the separate OpenObserve lab cluster (`kubectl -n monitoring port-forward svc/openobserve 5080:5080`), pass a username and a password file rather than embedding credentials in the URL:

```sh
kubectl -n monitoring get secret openobserve-credentials -o jsonpath='{.data.password}' | base64 -d > /tmp/prom-password
go run ./cmd/kubelynx -prometheus-url http://localhost:5080/api/default/prometheus \
  -prometheus-basic-auth-username root@example.com -prometheus-basic-auth-password-file /tmp/prom-password
```

The startup log's `prometheus_auth` field shows which mode is active: `none`, `bearer-file`, `basic-file`, or `url-userinfo`. Credentials embedded in `-prometheus-url` (`http://user:pass@host`) still work, but the password is redacted wherever KubeLynx logs the URL.


## Built-in defaults

| Setting | Default |
|---|---|
| HTTP ports (protocol filter, Beyla) | `80, 443, 3000, 5000, 8000, 8080, 8443` |
| gRPC ports (protocol filter, Beyla) | `50051, 9090` |
| TCP ports that keep their own edge | `20, 21, 22, 25, 53, 80, 110, 143, 443, 465, 587, 993, 995, 3000, 3306, 5000, 5432, 6379, 8000, 8080, 8443, 9090, 9200, 27017, 50051` |

A file passed to `-protocol-ports-file` or `-tcp-port-allowlist-file` replaces the matching list. It doesn't merge with it.
