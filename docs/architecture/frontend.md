# Frontend

A React 19 app in `web/`, built with Vite, tested with Vitest, linted with oxlint. The graph canvas is `@xyflow/react`. A release build embeds the bundle in the Go binary ([ADR 0001](../adr/0001-single-image-packaging.md)). In development, `npm run dev` serves it on `:5173` and proxies `/api` to the backend on `:8080`.

![Workload selected: kind, focus depth, inbound and outbound flows](../images/workload-panel.png)

## Data flow

```text
on load: /api/config, /api/sources, /api/namespaces, /api/protocols
Graph tab:    poll /api/topology?namespace&protocol&source  every refreshIntervalMs
Overview tab: /api/topology?namespace=all + /api/timeseries  (no extra summary endpoint)
```

- **Polling pauses** when the browser tab is hidden (`useDocumentVisible`) and while the user presses **Pause**. It resumes with an immediate refresh.
- **A failed background refresh** keeps the last graph on screen. It isn't flagged as stale yet (#123).
- **Defaults come from the backend** (`/api/config`, `/api/sources` `default`, `/api/namespaces` `all`). The UI never hardcodes values the API owns. `?refreshInterval=<ms>` and `?source=` URL params override them for one tab. The graph waits for `/api/sources` before its first load, unless the URL names a source. After 5 seconds or a failure it loads without one (so Beyla), and a late answer still applies.
- **The URL carries the view** (`lib/viewUrl.ts`, `lib/useViewUrl.ts`; parameters in [Configuration](../configuration.md#url-parameters)). A new selection adds a history entry; every other change replaces the current one. A selection from the URL waits for its graph to load, and is dropped with a notice if the graph doesn't have it. A failed load leaves it waiting.

## Views

**Graph tab.** Namespace bands hold Workload nodes, and edges are drawn with moving dots:

| Feature | Where |
|---|---|
| Band layout: vertical, horizontal, or auto-packed to the canvas | `lib/bandArrangement.ts`, `lib/bandPacking.ts`, `lib/layout.ts` |
| Edge routes around Workloads: from ELK inside a namespace, from our own router between two and after a drag. An edge without one is a plain elbow. | `lib/edgeRoute.ts`, `lib/edgeRouter.ts`, `lib/edgeRouting.ts` |
| Dragged node positions, saved per namespace selection and arrangement (**Rearrange** clears them) | `lib/nodePositions.ts`, `lib/dragRefresh.ts` |
| Collapse a namespace into one node, or **Focus** one namespace | `lib/namespaceCollapse.ts` |
| Focus mode with caller/dependency depth (1 hop, 2 hops, all) | `lib/focusDepth.ts`, `lib/reachability.ts` |
| Dimming for search, focus, a selected flow and *show only problems*. Opacity only, never a re-layout. | `lib/graphEmphasis.ts` |
| Issues summary: erroring flows and plaintext/mixed mTLS | `lib/flowProblems.ts`, `IssuesSummary.tsx` |
| Edge glyphs: mTLS lock and error severity | `lib/flowSecurity.ts`, `lib/flowErrors.ts`, `FloatingEdge.tsx` |
| Flows table with search and sorting; selecting a flow shows its PromQL | `FlowsTable.tsx`, `FlowDetailPanel.tsx` |
| Display ▾ options: edge labels, low-traffic cutoff, plaintext highlight. They change how the graph is drawn, never the data. | `lib/displayOptions.ts` |

**Routes ELK can't give.** ELK lays out one namespace at a time, so it never sees edges between two. It also can't route around Workloads that were dragged. The graph is drawn with elbows first, and `lib/edgeRouter.ts` replaces them from a web worker (about a second for 500 edges). No route runs behind a Workload, give or take 2 units at its border. Other namespaces' bands and all headers cost extra, so a route crosses them only when the way around is long. An edge with no clear way stays an elbow.

**Band buttons.** A band is drawn below the edges, but its Collapse and Focus buttons are drawn above them (`components/NamespaceBand.tsx`), so an edge crossing a header never takes their clicks.

`lib/edgeRouting.ts` decides when to route, with one rule: an edge is routed when it has no route that fits where the Workloads are now. Routes that fit never move, so a drop doesn't reshuffle the graph and a refresh that only changes rates routes nothing. An edge that ELK routed gets that route back as soon as it fits again and its current one doesn't, so moving a Workload away and back restores the lines inside its namespace. An edge with no clear way is tried again only once a Workload moves, comes, goes or changes size, or on Rearrange.

During a drag nothing is routed: edges whose route no longer fits are elbows. They are routed on drop, or half a second after the last arrow key press. That covers the edges of the dragged Workloads, inside their namespace too, and any others now blocked. A new drop replaces a run still under way.

These routes aren't saved, so a reload computes them again for the saved positions. Rearrange brings back ELK's own, and drops a run still under way. If the worker fails, the elbows stay and the console says why; the next move or Rearrange tries again.

**Overview tab.** Cluster-wide stat tiles and traffic charts, computed from the same `/api/topology` response, plus `/api/timeseries` (`lib/overview.ts`, `TrafficCharts.tsx`).

![Overview tab](../images/overview.png)

## Rules the UI keeps

- **A node is a Workload, never a "Service"** ([CONTEXT.md](../../CONTEXT.md)).
- **Rates are formatted by `Flow.metric`** (`lib/format.ts`): bytes and requests are never mixed up. Edge thickness and table sorting use the raw rate within one response only, so the two units are never compared.
- **"Can't observe" is not "zero".** Beyla and TCP flows show mTLS and error columns as *n/a*, never 0 %.
- **mTLS wording** is "mTLS" / "plaintext", never "secure" / "insecure".
- **Text meets 4.5:1 contrast** in both themes, checked by `App.css.test.ts`. `--text-disabled` is below that, so it is only for disabled controls.
- **The flows table is one Tab stop.** Arrow keys, Home and End move between flows, and Enter or Space selects one.
- **Settings that survive a reload** (theme, positions, display options, focus depth) live in `localStorage`. Every access is wrapped so a blocked storage falls back to defaults.
