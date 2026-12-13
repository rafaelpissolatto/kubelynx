# Security model

## What KubeLynx can reach

- **Prometheus only.** It sends read-only PromQL queries (`/api/v1/query`, `/api/v1/query_range`, `/api/v1/label/.../values`).
- **No Kubernetes API.** The chart creates no ServiceAccount, Role or ClusterRole, and the pod mounts no API token (`automountServiceAccountToken: false`).
- **No writes.** The container runs non-root with a read-only root filesystem, and the binary writes no files ([ADR 0001](../adr/0001-single-image-packaging.md)).

## Who can reach KubeLynx

**KubeLynx has no authentication of its own.** Anyone who can reach the Service can see your cluster's workloads and traffic, and the PromQL behind it. Keep it on the cluster network (port-forward), or put it behind your ingress auth and a NetworkPolicy before exposing it.

## Credentials for Prometheus

Bearer tokens and Basic-auth passwords come **only from files** (mounted Secrets), re-read on every request, so rotation needs no restart ([ADR 0005](../adr/0005-prometheus-credentials-from-files.md)):

- **Never in the open:** secrets never appear in flags, environment variables or logs. Logs show only the file path and the `prometheus_auth` mode.
- **Same host only:** credentials go only to the configured Prometheus host, never on a cross-host redirect.
- **Embedded URL credentials** (`http://user:pass@host`) still work, but the password is redacted wherever the URL is logged.
- **Plain HTTP warning:** sending a token over `http://` logs a warning at startup.

## PromQL injection

User input reaches PromQL only as namespace names, protocol and source:

- **Protocol and source** are checked against fixed lists (`400` otherwise).
- **Namespace names** are regex-escaped (`regexp.QuoteMeta`) and then quoted (`%q`), so a value can't break out of its matcher or widen the regex.

## Supply chain

CI and release scan the code, dependencies, git history and image. All actions are pinned to commit SHAs, and the release image carries an SBOM and build provenance. See [security-scanning.md](../contributing/security-scanning.md) and [ADR 0006](../adr/0006-release-pipeline.md).
