# Single container image, backend embeds the frontend

KubeLynx ships as one container image: the Go backend serves its own API and the Vite-built React frontend, embedded into the binary via Go's `embed` package. We considered the more common split of a separate frontend (nginx-served) and backend API image, but rejected it — this is a single-purpose, single-replica visualization tool, not a system that needs independent scaling or release cadences for its UI versus its API. One image keeps the Helm chart to a single Deployment and halves the ops surface, matching the "lightweight" goal.

## Consequences

- **The embed sits behind the `embedui` build tag** (`web/embed_ui.go`), with a no-embed fallback (`web/embed_none.go`). `web/dist` is git-ignored, so `go build/vet/test ./...` must work on a fresh clone with no frontend build. The Dockerfile builds the frontend first, then the binary with `-tags embedui`.
- **Asset serving is strict.** A missing file under `/assets/` returns 404 instead of falling back to `index.html`. Otherwise a stale tab asking for an old bundle would get the app shell back under a one-year `immutable` cache header. `/api/` paths 404 the same way, and directories under `/assets/` are never listed. Any other unknown path gets the app shell, so a deep link never 404s.
- **The chart renders exactly one Deployment and one Service**, and no RBAC objects. The pod uses the namespace's `default` ServiceAccount with `automountServiceAccountToken: false`, which gives zero permissions without adding a ServiceAccount object. `dev/scripts/check-chart.sh` enforces this.
- **The container is locked down:** non-root (UID 65532, distroless `nonroot`), `readOnlyRootFilesystem`, no privilege escalation, all capabilities dropped, `RuntimeDefault` seccomp. The binary writes no files. If that ever changes, mount an `emptyDir` at `/tmp`.
- **One replica, served at `/`.** There are no PodDisruptionBudget or HPA templates, and no sub-path support (Vite's `base` stays `/`).

## Alternatives considered

- **Separate nginx frontend image + API image.** Two images and two Deployments for a single-replica tool.
- **An untagged `//go:embed all:dist` with a committed placeholder `web/dist/index.html`.** Vite empties `outDir` on every build, so the placeholder would keep showing up as a git diff, and a fresh clone would still need it to compile.
- **A dedicated ServiceAccount object with automount off.** Same zero-permission result as the `default` SA with automount off on the pod, but one more object to render.
