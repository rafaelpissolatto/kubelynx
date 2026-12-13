# Runtime settings reach the UI through `GET /api/config`

Some settings are operator-controlled (Helm values or backend flags) but only matter in the browser: the polling interval (`--refresh-interval`), the namespace-picker warning threshold and the edge error thresholds. The frontend is a static bundle embedded in the binary ([ADR 0001](0001-single-image-packaging.md)), so it can't read flags itself.

The backend serves them as JSON from `GET /api/config`:

```json
{"refreshIntervalMs": 15000, "namespaceWarnThreshold": 6, "errorWarnPercent": 1, "errorCriticalPercent": 5}
```

The UI fetches it on load and uses it as its defaults. A `?refreshInterval=<ms>` URL parameter still overrides the interval for one browser tab.

## Consequences

- A new operator setting the UI needs is a new flag + a new field here, following the `/api/protocols` and `/api/sources` pattern. Nothing is baked into the bundle at build time.
- `--refresh-interval` must be at least `1ms`: the endpoint reports whole milliseconds, so a shorter value would reach the UI as `0`.
- The Helm chart validates `refreshInterval` as a Go duration and fails the render on a bad value, instead of letting the pod crash-loop.

## Alternatives considered

- **Only the `?refreshInterval=` URL parameter.** A Helm value can't set a URL parameter, so the chart value would do nothing.
- **Rewriting `index.html` at serve time** (`<script>window.__KUBELYNX__=…</script>`). Conflicts with static serving and caching of the embedded assets, where a JSON endpoint fits the existing API style.
