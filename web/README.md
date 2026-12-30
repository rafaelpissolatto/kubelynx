# KubeLynx web

The React UI. React 19, Vite, Vitest, oxlint.

```sh
npm ci
npm run dev            # proxies /api and /auth to the backend on :8080
npm run dev:fixtures   # no backend or cluster: /api is answered from fixtures/
npm run lint && npm run build && npm test
```

To run it against a real cluster, see [docs/contributing/development.md](../docs/contributing/development.md).

## Fixture mode

`npm run dev:fixtures` answers `/api/*` from `fixtures/` instead of a backend. You can work on the UI and check it in a browser without kind, Prometheus or Go. Pick a scenario with `?fixture=` in the page URL. A banner at the bottom shows which one is active.

| `?fixture=` | What it shows |
| --- | --- |
| `small` (default) | 6 Workloads, 8 Beyla flows across 3 namespaces |
| `istio-problems` | Beyla and Istio data. Flows with errors (warning and critical), plaintext, mixed and unknown mTLS, and a Workload with no owner |
| `istio-only` | A cluster with Istio and no Beyla: 5 Workloads, 4 flows across 3 namespaces. The UI opens on Istio, on an empty `default` namespace |
| `big` | 326 Workloads and 1400+ flows across 9 namespaces, for layout and performance work. At this size the page draws only what is in view, and traffic animation is off unless you turn it on in the Display menu |
| `empty` | No flows and no namespaces: the empty state |
| `unreachable` | Prometheus is down: every endpoint that queries it returns 502 |
| `flaky` | Same data as `small`, but topology fails in bursts: 2 successes, then 3 failures. Add `&refreshInterval=1000` to see the refresh warning appear and clear quickly. The count is shared by every tab on the dev server |
| `signed-in-admin` | Same data as `istio-problems`, signed in as an admin who sees everything |
| `signed-in-team` | The same cluster for a user limited to `payments` and `shop`: the rest is one "Other namespaces" node. Any other namespace in the URL is refused, so add `&namespace=shop,data` to see the notice |
| `signed-in-no-namespaces` | Signed in, with no namespaces assigned |
| `session-expired` | `signed-in-team` until the 4th topology load, then 401. Add `&refreshInterval=1000` to get there quickly. "Sign in again" starts over |
| `oidc` | `signed-in-team`, with KubeLynx's own sign-in: opening it goes through `/auth/login` and back, and the user menu has "Sign out". That leads to `/`, without the scenario: add `?fixture=oidc` again |
| `signed-out` | Every request is a 401 |

An unknown name gets a 404 that lists the valid names, and the banner turns red.

The fixture server handles `namespace`, `protocol`, `source` and `range` the way the backend does. That includes the backend's 400s, checked before any 502, and the echoed `range` in Go's duration format (`15m0s`). A missing or malformed fixture file is answered with a 500 that names it. It doesn't copy how Beyla classes ports as HTTP or gRPC: the protocol filter matches each flow's `protocol` field.

How it works:

- `fixtures/plugin.ts` is a Vite plugin. It's registered only in `--mode fixtures`, and only for the dev server. Production builds don't contain it; `fixtures/build.test.ts` checks that.
- `fixtures/server.ts` maps each request to a response. It reads the scenario from `?fixture=` in the page URL, sent in the `Referer` header, so the app's code doesn't change. The app keeps `fixture` when it writes its own URL parameters (`src/lib/viewUrl.ts`).
- Files are named `scenarios/<name>/<endpoint>[.<source>].json`. A file not found there is read from the scenario it builds on, if any (`SCENARIO_DATA`), then from `shared/`. Each file has the backend's response shape. `internal/api/fixtures_contract_test.go` decodes each one into the Go type and rejects unknown fields, so a backend change that breaks a fixture fails `go test`.
- `fixtures/big.ts` generates `big` from a fixed seed. After changing it, run `npm run fixtures:big` and commit the output; a test fails if the committed files don't match.

To add a scenario:

1. Add a folder under `fixtures/scenarios/`.
2. Add the scenario to `SCENARIO_DATA` in `server.ts`.
3. Add a row to the table above.

## Measuring performance

`perf/measure.ts` loads the `big` fixture in headless Chromium and prints the longest main-thread task, the time ten arrow-key pans take, the DOM size, and how busy the main thread is over 20 s (which spans a refresh). Run it by hand before and after a rendering change. It isn't part of CI, because the numbers only compare on one machine.

```sh
export CHROME_PATH=/path/to/chrome       # or pass --chrome; Chromium only
npm run build && npm run perf            # the production build in dist/
npm run perf -- --dist ../other/web/dist # another build, to compare
npm run perf -- --url http://localhost:5173  # a running dev:fixtures server
```

Add `--runs 5` for more runs (3 by default; the median is reported), `--animation on|off` to force the traffic dots, or `--fixture <name>`. When it serves `dist/`, each refresh changes every rate slightly, as a real cluster would; the dev server repeats the same data, and its numbers include React's development overhead. Each pan waits for a frame, so ten can't take much less than 150 ms.
