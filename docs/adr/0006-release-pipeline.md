# Releases: image and OCI chart on GHCR, one version, tagged from commit messages

Each release publishes three artifacts under one version `X.Y.Z`, all from GitHub Actions with only `GITHUB_TOKEN`:

| Artifact | Where |
|---|---|
| Multi-arch image (amd64 + arm64) | `ghcr.io/rafaelpissolatto/kubelynx:X.Y.Z` (plus `X.Y` and `latest` for stable releases) |
| Helm chart, as an OCI artifact | `oci://ghcr.io/rafaelpissolatto/charts/kubelynx`, version `X.Y.Z` |
| GitHub Release | `vX.Y.Z`, generated notes, chart `.tgz` attached |

**Chart and image move in lockstep.** The chart's `version` and `appVersion` are stamped from the tag at package time. `Chart.yaml` keeps the placeholder `0.0.0-dev`, which refuses to render without `image.tag`, so a source checkout can never silently run an older published image. The chart is pushed only after the image push succeeds, so a published chart never points at a missing image.

**Tags come from Conventional Commits.** Originally a maintainer pushed `v*` tags by hand. That was later automated: `auto-release.yml` runs after each green `ci` run on `main`, derives the next SemVer from the commit subjects since the last stable tag (`.github/scripts/next-version.sh`), pushes the tag and calls `release.yml`. `feat` bumps minor, `fix`/`perf`/`refactor` bump patch, and `docs`/`chore`/`ci`/`test`/`style`/`build` alone don't release. [docs/contributing/releasing.md](../contributing/releasing.md) has the details.

## Consequences

- Every third-party action is pinned to a commit SHA. Jobs declare least-privilege `permissions`, and `ci.yml` uses `pull_request`, never `pull_request_target`.
- The amd64 image is scanned with Trivy before anything is pushed; arm64 can only be scanned by digest after the multi-arch push. A fixable HIGH/CRITICAL finding in either blocks the chart and the GitHub Release, but an arm64 finding comes after the image tags are already on GHCR (see [releasing.md](../contributing/releasing.md) and [security-scanning.md](../contributing/security-scanning.md)).
- arm64 is only built at release time. PR CI builds amd64, which catches Dockerfile breakage without slow QEMU builds.
- `latest` moves on every stable release. The chart always pins its `appVersion`, so this only affects ad-hoc `docker run` users.

## Alternatives considered

- **A classic Helm repo on GitHub Pages** (`chart-releaser-action`, `gh-pages` + `index.yaml`). Needs an extra branch and index maintenance, and stores the chart apart from the image. OCI on GHCR reuses the same registry and token.
- **Independent chart versions.** Chart-only changes are rare; lockstep removes a whole class of version-drift mistakes. Revisit if chart-only patch releases become common.
- **Committing version bumps back to `Chart.yaml`.** Needs `contents: write` on `main` and a branch-protection bypass; stamping at package time gives the same result.
- **release-please / semantic-release.** More process than a single-maintainer repo needs; a small script over commit subjects does the job and pushes the same `v*` tags.
- **Docker Hub.** Needs a separate account and secret; GHCR works with `GITHUB_TOKEN` alone.
