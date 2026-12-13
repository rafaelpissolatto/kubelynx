# Prometheus credentials come from files, re-read on every request

KubeLynx often queries a Prometheus-compatible API that needs credentials: Thanos, Mimir, Cortex and Grafana Cloud take a bearer token, and OpenObserve or a Prometheus behind an auth gateway take HTTP Basic auth. The binary accepts credentials **only from files**:

- `--prometheus-bearer-token-file`: the file's content (trimmed) is sent as `Authorization: Bearer <token>`.
- `--prometheus-basic-auth-username` + `--prometheus-basic-auth-password-file`: HTTP Basic auth, with the password read from the file.

The file is read once at startup, which fails fast if it's missing or empty, and then **re-read on every request**. A rotated Kubernetes Secret, which kubelet swaps atomically through the mounted symlink, applies without a restart. The chart only references existing Secrets (`existingSecret`) and mounts them as files.

The client is a small `http.RoundTripper` in `internal/promclient`. It only sends credentials to the configured Prometheus host, never on a cross-host redirect, including the same-host hops a redirect chain makes on the foreign host (A→B→B).

## Consequences

- Secrets never appear on the command line, in `ps`, in the pod spec or in environment variables. Logs show only the file path and the auth mode (`prometheus_auth` = `none`, `bearer-file`, `basic-file` or `url-userinfo`). Credentials embedded in `--prometheus-url` still work but are redacted wherever the URL is logged.
- Bearer and Basic auth are mutually exclusive, and the chart refuses to render with only half of the Basic-auth pair.
- Sending a token over plain `http://` logs a startup warning. It isn't an error, because in-cluster HTTP behind a NetworkPolicy is a legitimate setup.
- An unreadable file after startup fails that request through the normal error path (`502`, "Prometheus unreachable" in the UI). The process keeps running.
- Not supported: mTLS client certificates, OAuth2, per-user credentials. `prometheus/common/config` would add them (see below).

## Alternatives considered

- **A literal secret flag or an environment variable.** A flag shows up in `ps` and the pod spec. An env var from `secretKeyRef` can't rotate without a restart, and it leaks through `/proc/<pid>/environ` and crash dumps.
- **`github.com/prometheus/common/config`** (`NewFileSecret` and its round-trippers). This was the first implementation. It added 13 indirect modules (`x/oauth2`, `golang-jwt`, `yaml`, …) and grew the stripped binary from 11.3 MB to 12.6 MB, to replace about 30 lines of standard library. It remains the natural upgrade path if TLS or OAuth2 support is requested.
- **Reading the file once and caching it.** Rotation would need a restart. One small file read per query is negligible next to the PromQL query, and Prometheus does the same for its own `*_file` settings.
- **Having the chart create the Secret from a plaintext value.** Plaintext secrets in values files are an anti-pattern, so only `existingSecret` is supported.
