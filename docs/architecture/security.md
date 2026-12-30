# Security model

## What KubeLynx can reach

- **Prometheus.** It sends read-only PromQL queries (`/api/v1/query`, `/api/v1/query_range`, `/api/v1/label/.../values`).
- **Your identity provider, with `auth.mode: oidc` only.** It reads the provider's settings and signing keys, and trades each sign-in's code for an ID token. By default, and with `auth.mode: proxy`, Prometheus is all it calls.
- **No Kubernetes API.** The chart creates no ServiceAccount, Role or ClusterRole, and the pod mounts no API token (`automountServiceAccountToken: false`).
- **No writes.** The container runs non-root with a read-only root filesystem, and the binary writes no files ([ADR 0001](../adr/0001-single-image-packaging.md)).

## Who can reach KubeLynx

**By default there is no sign-in.** Anyone who can reach the Service can see your cluster's workloads and traffic, and the PromQL behind it. Keep it on the cluster network (port-forward), or put it behind your ingress auth and a NetworkPolicy before exposing it.

Sign-in and access rules are optional ([ADR 0007](../adr/0007-optional-sign-in-and-namespace-access.md)). Users sign in through a login proxy, or KubeLynx signs them in itself.

**With `auth.mode: proxy`, the network decides who can be believed.** KubeLynx takes the user from request headers on connections from `trustedProxies`, so anyone who can connect from one of those addresses can claim to be an admin. A pod's address changes when it restarts, so in practice that is often the whole pod range, which means every pod in the cluster. The NetworkPolicy in the [install guide](../install.md#sign-in-and-team-access) is therefore part of the setup, and it only works if the cluster's network plugin enforces NetworkPolicies. `kubectl port-forward` arrives from `127.0.0.1`: don't trust that address unless the proxy is a sidecar.

Use oauth2-proxy 7.13.0 or later. Earlier versions let clients pass underscore variants of the headers ([GHSA-vjrc-mh2v-45x6](https://osv.dev/vulnerability/GHSA-vjrc-mh2v-45x6)). KubeLynx doesn't read those variants either way.

**With `auth.mode: oidc`, KubeLynx signs users in itself** (`internal/access/oidc.go`):

- **Tokens stay in the backend.** The ID token is verified (signature, issuer, audience, expiry, nonce), read once and dropped. The browser only gets a random session ID, in a cookie that is `HttpOnly`, `SameSite=Lax`, and `Secure` with a `__Host-` prefix when the public URL is `https`.
- **Only the browser that started a sign-in can finish it:** its state, nonce and PKCE verifier wait in a cookie there. After signing in, users only return to paths on KubeLynx itself.
- **Signing out ends the session in the backend,** so a copied cookie stops working. Requests from other sites can't sign anyone out.
- **An `https` issuer can't move sign-in to plain HTTP,** and the client secret never follows a redirect to another host.
- **An email address counts only if the provider doesn't say it's unverified.** Some providers never say, see the [notes per provider](../install.md#built-in-sign-in).

The rules are enforced in the backend, in two places:

- **One gate in front of all of `/api/`** (`internal/access`) finds the user and works out their namespaces. A handler that isn't behind it sees no namespaces at all, so a mistake hides data instead of leaking it.
- **`internal/topology` applies those namespaces twice:** in the PromQL, and again on every sample that comes back. A denied request never reaches Prometheus, and is logged with the user and the namespaces they asked for.

Layouts are saved in the browser's `localStorage`, under namespace and Workload names. With sign-in on, the UI clears them when a different user signs in on that browser, and on "Sign out". After that, no open tab saves the old user's layouts again.

## Credentials for Prometheus

Bearer tokens and Basic-auth passwords come **only from files** (mounted Secrets), re-read on every request, so rotation needs no restart ([ADR 0005](../adr/0005-prometheus-credentials-from-files.md)):

- **Never in the open:** secrets never appear in flags, environment variables or logs. Logs show only the file path and the `prometheus_auth` mode.
- **Same host only:** credentials go only to the configured Prometheus host, never on a cross-host redirect.
- **Embedded URL credentials** (`http://user:pass@host`) still work, but the password is redacted wherever the URL is logged.
- **Plain HTTP warning:** sending a token over `http://` logs a warning at startup.

The client secret for `auth.mode: oidc` works the same way: a file only, re-read on every sign-in, never logged.

## PromQL injection

User input reaches PromQL only as namespace names, protocol and source:

- **Protocol and source** are checked against fixed lists (`400` otherwise).
- **Namespace names** and the prefixes in access rules are regex-escaped (`regexp.QuoteMeta`) and then quoted (`%q`), so a value can't break out of its matcher or widen the regex.

## Supply chain

CI and release scan the code, dependencies, git history and image. All actions are pinned to commit SHAs, and the release image carries an SBOM and build provenance. See [security-scanning.md](../contributing/security-scanning.md) and [ADR 0006](../adr/0006-release-pipeline.md).
