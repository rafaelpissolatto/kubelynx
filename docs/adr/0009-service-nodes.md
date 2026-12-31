# Service nodes, for the Istio source

With the Istio source, a Kubernetes **Service** becomes a node between callers and Workloads: `client → svc/foo → foo` and `foo-canary`. Requests that no Workload took end at it. Hosts that a ServiceEntry declares become nodes too. Until now a node was always a Workload ([ADR 0002](0002-istio-telemetry-source.md)).

Status: **proposed** (#92). Nothing is built. See [On acceptance](#on-acceptance) for the edits that go with it.

> **A canary split by an `HTTPRoute` still isn't drawn as a fork.** Istio reports only the Services *behind* the route. You see `client → svc/foo-stable → foo` and `client → svc/foo-next → foo-canary`, with nothing joining them. Only a Service that selects several Workloads forks.

Accepting this ADR also settles three points: **All** is the default, external hosts are shown, and decision 6 is built first.

## Decisions

1. **A Service is a node with a `kind`, in the same `nodes` list.** An absent `kind` means a Workload, so today's responses keep their shape, as with `masked`.

   | `kind` | ID | Stands for |
   |---|---|---|
   | absent | `ns/name` | A Workload |
   | `service` | `svc:ns/name` | A Kubernetes Service |
   | `external` | `ext:ns/host` | A host declared in a ServiceEntry, in the namespace of that ServiceEntry |

   A Service and its Deployment usually share a name, hence the prefix.

2. **A Flow still runs from caller to Workload, and `services` says how it got there.** What identifies a Flow doesn't change. The browser draws the hops from `services`, and the server never sends them.

   ```json
   {"source": "shop/web", "target": "shop/foo", "protocol": "http", "rate": 1.4, …,
    "services": [{"id": "svc:shop/foo", "rate": 0.9, "security": "mutual_tls", "outcomes": {"2xx": 0.9}, "errorRate": 0, "query": "…"},
                 {"rate": 0.5, "security": "none", "outcomes": {"2xx": 0.5}, "errorRate": 0}]}
   ```

   - **The entries always add up to the Flow**, in rate and in outcomes. The entry without an `id` is what went through no known Service: a pod IP, a headless Service, or a caller outside the mesh. Without any known Service, `services` is absent and the Flow stays a direct edge.
   - `query` is there only when the Flow has several entries.
   - `idle: true` means that nothing went through it in the last 5 minutes (decision 7).

3. **A request that no Workload took is a Flow that ends at the Service**: a waypoint denied it, or no backend was healthy. This replaces the even split of #130 over the Workloads behind the Service.

4. **One opt-in API parameter, `/api/topology?services=true`.** Without it the response has the same shape as today. With `source=beyla` it is a `400`. The browser decides which Services to draw, so there is no server flag.

5. **The Service is read only from a reporter that knows which one was called**: `waypoint`, or `source`, the caller's ztunnel. The backend's ztunnel (`destination`) can guess wrong (see [Evidence](#evidence)). A name is a Kubernetes Service if `destination_service` starts with `<name>.<namespace>.svc.`, and otherwise an external host.

   A Flow into a waypoint names no Service, or the waypoint would look like one of its backends. No label marks a waypoint, and its name proves nothing, so there are two rules:
   - A Workload counts as a waypoint when a `mutual_tls` `source` report into it names a Service that a waypoint also reports on, and no waypoint report names that Workload behind that Service. A backend that only just got a waypoint counts as one too, until its first request through it, so its old, idle Flow is a direct edge until then.
   - A Service in another namespace than the Workload isn't named, and its part has no `id`. A waypoint can have a namespace of its own, and a namespace filter then hides the reports that the first rule needs. A Service with a hand-made EndpointSlice for a pod elsewhere loses its name too, and is a direct edge at the full rate.

6. **Each TCP connection is counted once.** Today a rate between two meshed Workloads is double the real one, because Istio reports it once per reporter and the samples are added up ([`topology-model.md`](../architecture/topology-model.md)). For each pair of Workloads, add:
   - what a waypoint reports,
   - what either ztunnel reports with a policy other than `mutual_tls`: normally only one side is in the mesh, so only one reports it,
   - **the larger** of the `source` and `destination` reports with `mutual_tls`: both sides report these connections, unless one of them isn't scraped. `services` divides this part by how much each Service's bytes grew in the caller's ztunnel over the last 5 minutes. If none grew, a new connection to a single Service counts for that Service, and anything else has no `id`.

   This is decided before access rules mask anything, or several masked callers would be compared as one. It is a separate change that comes first, with or without `services`.

7. **Names last as long as their series, and "recent" means 5 minutes.** A rate of 0 can't tell a quiet minute from a Service nobody uses any more, and a single failed request never has a rate above 0. So one more query, in place of the kube-state-metrics lookup of #130, returns every series of the last 5 minutes with its growth in them. A series with no sample in the 5 minutes before is new, and comes with its whole count too.
   - An entry is `idle`, and a Flow that ends at a Service goes, when neither number is above 0.
   - TCP is divided by growth only. The whole count of a series that comes back after a long gap would swamp the others.
   - Names survive a scrape gap of up to 5 minutes.
   - Some requests show for less than 5 minutes: one made during a 4-minute gap for under a minute after it, and one made after a ztunnel or waypoint container restarted for 1 to 4 minutes, up to 4 minutes late.

8. **External hosts are shown when Istio names them, and dropped otherwise.** Traffic to an undeclared host arrives with every destination label `unknown`. A host is identified by `destination_service`, because ztunnel puts the ServiceEntry's own name in the other labels, `destination_workload` included. `PassthroughCluster` and `BlackHoleCluster` stay dropped.

## Which Services are drawn

**Display ▾ gets "Service nodes"**, with three choices:

| Choice | Draws | In a link |
|---|---|---|
| **All** (default) | Every Service that a Flow names | nothing |
| **Splits & rejected** | Only a Service with several Workloads that aren't `idle`, or where requests ended. Every other one is only named in the Flow detail | `services=splits` |
| **Hide** | Today's graph, asked for without `services=true` | `services=hide` |

- It is saved per browser with the other display options, as `serviceNodes`. As with those, a link wins over the saved choice and doesn't change it. Without `services` it shows All.
- Changing between the first two redraws the same response. Hide asks for a new one.
- With Beyla the option is disabled and says why, keeps the saved choice, and isn't written in links.
- **Existing users see a different graph after upgrading**: more nodes, and other error rates on Workloads that used to get a share of the rejected requests.

**When a hop comes and goes:**

| | All | Splits & rejected |
|---|---|---|
| A canary is idle | Nothing changes | The fork closes 5 minutes after the last request to all Workloads but one |
| Requests stop ending at a Service with no Workload | It goes after 5 minutes | The same |
| A caller's ztunnel isn't scraped | The Flows only it reported go within a minute, as today. The others keep their route for 5 minutes, and then their TCP becomes a direct edge, at the rate the backend's ztunnel reports | The same, but a fork closes after a minute if only that ztunnel reported the other Flow |
| A waypoint isn't scraped | Its HTTP edges and rejected requests go after a minute, as today. After 5 minutes it is no longer recognised as a waypoint, so the hop into it is drawn through the Service | Its forks close after a minute, with their edges |
| A filter hides one backend | The Service stays | The fork closes, because a Service is judged by the Flows in view |

A Service is only drawn to Workloads in its own namespace (decision 5), so a namespace filter takes a prong away only if no caller in view reached it.

## How hops behave

A hop is a merged edge, like those of a collapsed namespace. **Only Flows are counted**, never hops, in the header, the Flows table, the issue counts and the Overview, and Services and hosts aren't counted as Workloads. So into a Service = out of it + what ended there.

- **Look.** `svc/foo` in a rounded box, with a badge when requests ended there: "Service · 0.5 req/s ended here". An external host has a dashed border.
- **Lock and error rate** come only from the parts with traffic. A part at rate 0 changes neither, even without `outcomes`. If every part is at 0, the lock is unknown and errors are 0 %, as on an edge at rate 0 today.
- **Selecting or hovering a hop** answers who reached which Workload. `client → svc/foo` lights the second hops its traffic took, and `svc/foo → foo` lights every caller that reached `foo`. Labels then show the lit part: "1.4 of 2.5 req/s". The panel lists the hop's Flows, each with only its part through that Service.
- **PromQL.** A hop that several Flows share has no query of its own. Each Flow in its list opens the Flow detail, which has them.
- **Selecting a Flow**, in the table or with `flow=`, highlights every hop it uses, each labelled with that Flow's part, and brings both ends and the Service into view.
- **Focus walks Flows, not hops.** Passing through a Service costs no depth. Focusing `client` lights none of the other callers of `svc/foo`, and focusing `foo-canary` only the callers that reached it.
- **Collapsing** comes after deciding which Services are drawn, so it can't open or close a fork. Parts of Flows with the same two ends on screen become one edge.
  - The callers' namespace: `web/* → svc/foo` carries everything, rejected requests included, and the fork stays.
  - The Service's namespace: the Service folds in with its Workloads, and one `client → shop/*` counts each Flow once.
- **Low-traffic cutoff and Show only problems.** The cutoff ranks Flows, and a hop goes when all its Flows have. A hop is a problem if any part on it is, even when its own error rate looks fine, so the graph shows every problem the header counts.
- **Search** finds a drawn Service by `svc/foo` or `shop/foo`.

**Links.** `flow=` keeps its format. A target may be a Service or host, and a hop is written like any merged edge: `flow=shop/web,svc:shop/foo,http,,requests`. `workload=svc:shop/foo` selects a Service. If a linked hop or Flow is no longer there, the UI selects the caller and says so. Few old links are lost: in the lab, 2 of 37 Flows and 2 of 20 Workloads.

**Saved positions stay valid.** A new Service is placed in free space next to its callers, and existing nodes don't move, unless the "auto" band arrangement picks another shape for the new size. Changing this option did that in the lab, and moved 21 of 24 nodes, so it must keep the shape on screen. A Service that the user dragged, and that goes and comes back, is placed again, as a Workload is today.

**Namespace access** ([ADR 0007](0007-optional-sign-in-and-namespace-access.md)). `Other namespaces → svc/foo → foo` works, without a query. A Service or host the user can't see becomes "Other namespaces" as a target, and its entry in `services` loses its `id` and `query`. This check runs last, on every entry, and is what guarantees that no hidden name leaks: it doesn't rely on recognising waypoints.

**Past views and comparison** ([ADR 0008](0008-past-views-and-comparison.md)). The query of decision 7 runs at `at`, but reads 10 minutes of samples, past that ADR's limit of 5. A comparison matches Flows, never hops. A Service is drawn when either side calls for it, and a hop says how many of its Flows are new, gone or changed, as a collapsed namespace's edge does. A Flow that only moved to another Service isn't a change.

## Evidence

Measured on 2026-12-31 (UTC) on the dev lab: Istio 1.31.4 in ambient mode, no sidecars. "Workload" and "Service" are `destination_workload` and `destination_service_name`.

| Case | Metric, reporter | Workload | Service |
|---|---|---|---|
| In mesh, L4 | `istio_tcp_*`, ztunnel `source` | real | the Service called |
| Same connections | `istio_tcp_*`, ztunnel `destination` | real | **unreliable**, see below |
| Headless Service, or a pod IP | `istio_tcp_*`, ztunnel `source` | real | `unknown` |
| Through a waypoint, L7 | `istio_requests_total`, `waypoint` | real | the Service called |
| Hop into that waypoint | `istio_tcp_*`, ztunnel `source` | the waypoint | the Service called |
| Denied by a waypoint | `istio_requests_total`, `waypoint`, `403` | `unknown` | the Service called |
| Denied by ztunnel (L4) | `istio_tcp_connections_failed_total`, both, flag `DENY` at the backend; 0 bytes | real | the Service called |
| No healthy backend, waypoint (no pods selected, scaled to 0, or never ready) | `istio_requests_total`, `waypoint`, `503`, flag `UH` | `unknown` | the Service called |
| No healthy backend, L4 only | **no series at all** | – | – |
| One Service, two Workloads | as L4 and L7 above | `foo`, `foo-canary` | `foo` on both |
| Split by an `HTTPRoute` | `istio_requests_total`, `waypoint` | `foo`, `foo-canary` | **the route's backend Services**, not the one called |
| `HTTPRoute` to a missing Service | `istio_requests_total`, `waypoint`, `500`, flag `NC` | `unknown` | `unknown` |
| ServiceEntry, no waypoint | `istio_tcp_*`, ztunnel `source` | **the ServiceEntry's name** | the ServiceEntry's name (host in `destination_service`) |
| ServiceEntry through a waypoint | `istio_requests_total` and `istio_tcp_*`, `waypoint` | `unknown` | the host |
| Undeclared external host | `istio_tcp_*`, ztunnel `source` | `unknown` | `unknown` |

- **The backend's ztunnel guesses.** A caller outside the mesh that only ever called `svc/foo`, in two namespaces, was reported as calling `foo`, `foo-stable`, `foo-pods` and `split`: all Services over the same pods.
- **The even split dilutes a bad canary's error rate.** `foo-canary` failed 10.4 % of what it served. Today's graph makes that 6.9 %, because half of the denied requests count as its own.
- **Beyla does name Services, contrary to `CONTEXT.md`**, but only before NAT. The same bytes are counted again after NAT, towards the Workload, and nothing links the two.
- **The sums hold.** In two snapshots of the lab, every Flow equals its entries, and every Service has in = out + ended, in both modes. The per-entry query matched all 28 entries checked.
- **Hops are stable.** Replaying 47 minutes of the lab every 15 seconds, All rerouted 1 Flow, into a waypoint that hadn't reported yet, and Splits & rejected 4. With any one reporter missing for under 5 minutes, All rerouted nothing, but losing one ztunnel took 25 of 60 Flows away.
- **The query of decision 7 works for a single request**, whose rate was 0 throughout. One failed scrape, or a gap of 4 minutes, doesn't bring old failures back.
- **The waypoint rules hold.** They found a waypoint called `edge`, and left alone two Workloads called `waypoint`. With a waypoint in a namespace of its own, nothing was named into it, unfiltered or filtered to either namespace. With the rules switched off, the access check alone still let no hidden name through.

**TCP rules.** B/s over 3 minutes, against what the callers' own `curl` logs say was sent.

| Case | Sent | Today | `source`, else `destination` | **Decision 6** |
|---|---|---|---|---|
| Both in the mesh | 737 | 1,480 | 740 | 740 |
| One of two caller pods outside | 1,470 | 2,215 | 738 | 1,476 |
| Caller left the mesh, old series at 0 | 735 | 738 | 0 | 738 |
| One of two backend pods outside | 750 | 1,144 | 753 | 753 |
| Two callers, one's node not scraped | 1,470 | 2,215 | 738 | 1,476 |
| Caller moved to a node that isn't scraped | 735 | 738 | 0 | 738 |

- Connections that no scraped ztunnel saw can't be counted. With one of two ztunnels not scraped, the rule showed 1,187 of 2,347 B/s.
- A ServiceEntry whose endpoint is a meshed pod is still drawn twice, once as the host and once as the Workload, because the two sides name different targets.
- The larger of two reports is slightly high, because they are scraped at different moments: +0.35 % on average.

**Size.** "Edges" counts lines drawn. `big` is the UI's fixture of that name, with a Service in front of each called Workload, one in ten shared by two:

| | Lab: nodes | Lab: edges | `big`: nodes | `big`: edges | `big`: layout | `big`: edge routing | `big`: canvas |
|---|---|---|---|---|---|---|---|
| Hide (today) | 20 | 37 | 326 | 1,438 | 475 ms | 1.0 s | 118 Mpx |
| Splits & rejected | 25 (5 Services, 2 hosts) | 44 | 357 | 1,491 | 478 ms | 1.1 s | 117 Mpx |
| **All** | 33 (13 Services, 2 hosts) | 57 | 606 | 1,740 | 560 ms | 2.0 s | 205 Mpx |

- **With All, `big` takes about a second longer to settle.** Layout takes 18 % longer, and edge routing (median of 3, in Node) twice as long. Both run in a worker. While edges are routed, the graph is on screen with simpler lines, and a refresh only routes edges whose route no longer fits. `npm run perf` found no task of 50 ms or more on the main thread in any mode.
- **It is more to look at**: 86 % more nodes on 74 % more canvas. `big` doesn't fit on a screen in any mode.
- **All stays the recommended default.** The extra second is only for the largest graphs and doesn't block the page, and Splits & rejected avoids it.

Not tested: sidecar mode, `REGISTRY_ONLY` outbound traffic, gRPC, a ServiceEntry with a wildcard host or endpoints outside the cluster, several clusters, and a cluster domain other than `cluster.local`. Designed but not prototyped: masking in the UI, comparison, hovering a hop, the legend, what a link to a missing Flow does, bringing a linked Flow into view, and keeping the shape when the option changes.

## Consequences

- **A shared Service hides who reached which Workload** until you select, hover or focus something.
- **Outages show only behind a waypoint.** With ztunnel alone, a Service with no backend leaves no metric. Nor is an `HTTPRoute` to a missing Service shown, because the waypoint doesn't name it. And if a Service's endpoints are bare IPs, ztunnel names no Workload, so its TCP traffic looks as if it ended there.
- **A Service that only fails, once every 10 minutes, comes and goes.** After a scrape gap of more than 5 minutes, old failures can show again for up to 5 minutes.
- **TCP rates halve** between meshed Workloads once decision 6 is built, on the graph and the Overview.
- **A ServiceEntry shared from a central namespace** shows as "Other namespaces" under `mask`, to a Team without access to that namespace.
- **One query more when nothing was rejected**, and otherwise the same number, because the new one replaces the #130 lookup. It reads more than the main query: 5,494 samples in the lab, against 988.

## Alternatives considered

- **Ends only: a Service is a node only where requests ended, and is otherwise named in the Flow detail.** This was the first proposal. It is simpler, and always shows who reached which Workload. But a canary isn't drawn as a fork, the first thing #92 asked for.
- **Only the names on Flows, with no Service node.** Rejected requests would still have nowhere to go.
- **Two hops sent by the server as separate Flows.** Totals would count requests twice, and lose who reached which Workload.
- **A separate `services` list next to `nodes`.** Layout, search, selection and masking would each need a second path.
- **Simpler TCP rules**, like the one in the table. It shows live traffic as 0 when an old `source` series stays behind.
- **Services for Beyla**, from the Kubernetes API or its pre-NAT samples. Neither can say which Workload a Service sent a connection to, and the first needs new RBAC, against #59.

## On acceptance

Change the status above to accepted, and make these edits.

**`CONTEXT.md`**

- **Workload**: "The canonical identity of a node in KubeLynx's graph" becomes "What a node in KubeLynx's graph stands for, unless it has another `kind`". Its _Avoid_ line becomes "Service — see below, a distinct concept."
- **Service**, the whole entry:
  > The Kubernetes API object that gives Workloads a stable address. With the Istio source, it can be drawn between callers and Workloads, and requests that no Workload took end at it. A Flow still runs from Workload to Workload, and names the Services it went through. Beyla names a Service only on traffic captured before NAT, without linking it to a Workload, so its graph has no Service nodes. See ADR 0009.
  > _Avoid_: "service" for a Workload; showing a Service without its `svc/` prefix.
- **External host**, a new entry after Service:
  > A host outside the cluster that an Istio ServiceEntry declares. It is a node only with the Istio source, in the ServiceEntry's namespace. Hosts nobody declared aren't shown, because Istio doesn't name them. See ADR 0009.
  > _Avoid_: "external" for the "Other namespaces" node; "egress" for the node.
- **Hop**, a new entry after External host:
  > One drawn line of a Flow that goes through a Service: caller to Service, or Service to Workload. Several Flows can share one. It is never counted as a Flow. See ADR 0009.
- **"Other namespaces" node**: "It's the one exception to 'a node is always a Workload'" becomes "Like a Service or an External host, it isn't a Workload".

**`README.md`**, line 25: "never a Service" goes, and add "With Istio, the Services between them and external hosts can be shown too."

**`docs/adr/0002-istio-telemetry-source.md`**

- Under the title: "Status: accepted. Its Workload-only node identity is superseded for the Istio source by [ADR 0009](0009-service-nodes.md)."
- In the consequence "Node identity stays Workload-only", add at the end: "Superseded by ADR 0009 when `services=true`."
- In the #130 amendment, add at the end: "With `services=true` these requests end at the Service instead, and this lookup isn't used (ADR 0009)."
- In the #130 amendment, "TCP is unchanged, because a ztunnel L4 deny never opens a connection, so there's nothing to count" is wrong. Denied connections are counted in `istio_tcp_connections_failed_total`, with flag `DENY`. Replace it with: "TCP is unchanged: a ztunnel L4 deny carries no bytes, and already names its Workload."

**`docs/adr/0007-optional-sign-in-and-namespace-access.md`**: in "'A node is always a Workload' gets one exception", add at the end: "ADR 0009 adds two more, Services and external hosts."

**`docs/adr/0008-past-views-and-comparison.md`**

- Decision 3, after "as `flowId` already does": "A target can also be a Service or an external host (ADR 0009)."
- Decision 7, after "never a range query": "With `services=true`, one query also reads the 5 minutes before those (ADR 0009)."
- Decision 9, at the end: "The same goes for a hop through a Service (ADR 0009)."
- In "Requests a waypoint rejected are shared evenly", add at the end: "Not with `services=true`, where they end at the Service (ADR 0009)."

**`docs/agents/personas.md`**, UI persona: "never surface the word "Service" for a graph node" becomes "use "Service" only for a node whose `kind` is `service`".

The pages under `docs/architecture/` and the code comments that cite ADR 0002 change with the code.

## Building it

Four pull requests. Each needs the one before it:

1. Count each TCP connection once (decision 6).
2. `services=true` in the API.
3. The hops in the UI: drawing, collapse, focus and selection. The option is there, but starts at Hide.
4. Panels, links, search, legend and fixtures, and the default becomes All.
