# Past views, and comparing the graph with an earlier time

The graph gets a time control. A **past view** shows the graph as it was at one moment, and a **comparison** marks which Flows are **new**, **vanished** or **changed** between two moments. Until now `BuildTopology` always queried at `time.Now()`, so nobody could ask "what changed since 14:00?".

Both read what Prometheus already holds. KubeLynx still stores nothing, and without the new parameters the API answers exactly as before.

Status: accepted once merged (#127). Nothing is built yet.

## Decisions

1. **The server returns one graph per request, and the browser compares two.** `/api/topology` gets two optional parameters, and there is no comparison endpoint:

   | Parameter | Default | Values |
   |---|---|---|
   | `at` | now | An RFC 3339 time, such as `2026-12-30T14:00:00Z` |
   | `window` | `1m` | `1m` or `5m`: the time each rate is averaged over, ending at `at` |

   Leaving `at` out means now. Anything else that isn't listed, an empty `at` included, is a `400`. So is an `at` older than the history limit (decision 7), or in the future. Up to a minute in the future counts as now, because the browser's clock can run ahead. A response to a request with `at` has one more field, also called `at`: the time it used.

   **Every query behind the graph runs at `at`**, including the two kube-state-metrics lookups. Otherwise requests a waypoint rejected yesterday would be counted on today's Workloads.

2. **A past view uses the `1m` window; a comparison uses `5m` on both sides.** A past view then matches what the live graph showed. In a comparison, one minute is too short: a job that runs for 30 seconds every 4 minutes had traffic at only 25 % of the moments we tried, so it would keep appearing as new or vanished. With `5m` it was always there. Jobs that run less often than every 5 minutes still come and go (see Consequences).

3. **A Flow is present when its rate is above zero.** An idle connection can keep its series, and so its edge, at rate 0. Comparing edges alone would miss that its traffic stopped.

   | Class | Earlier | Later |
   |---|---|---|
   | **new** | no traffic | traffic |
   | **vanished** | traffic | no traffic |
   | **changed** | traffic | at least 3 times the rate, or at most a third |

   Flows are matched on source, target, protocol and port, as `flowId` already does, so with Beyla a Workload that moves from port 8080 to 9090 shows one vanished and one new Flow. Ports that fold into `multiple`, and Istio Flows, which have no port, show no such move. Workloads get no class of their own. A target can also be a Service or an external host (ADR 0009).

4. **The factor for "changed" is configurable, and very quiet Flows never count as changed.** `changeFactor` (`--change-factor`) defaults to 3, must be above 1, and reaches the UI through `/api/config`, like the error thresholds. The default isn't 2 because a steady job that runs every 4 minutes falls into a 5-minute window once or twice, so its rate doubles by chance. A Flow is skipped when both rates are under 0.1 requests/s or 1 KiB/s, because there a jump is mostly chance. That minimum is fixed. New and vanished have no such minimum: one request from an unexpected caller matters.

5. **Both sides of a comparison always have the same scope.** The view has one namespace, protocol and source selection, and changing it fetches both graphs again. Nothing can ask for two different ones, so there is nothing to refuse.

6. **"No data" is never shown as "no traffic".** Before the start of Prometheus' retention, or while Beyla was down, the graph is empty and every Flow would look new or vanished. When a request with `at` finds no Flows, the server checks whether the source had any samples in that window, with `count_over_time` rather than the plain `count` behind `/api/sources`, which looks back 5 minutes. If there were none, it answers `404`, and the UI says there is no data for that time instead of comparing. A user with no namespaces still gets an empty graph.

7. **Past queries are limited by age, and never repeat.** Every request is still an instant query over at most 5 minutes of samples, never a range query. With `services=true`, one query also reads the 5 minutes before those (ADR 0009). `historyLimit` (`--history-limit`) defaults to `168h` (7 days), and `0` turns past views and comparisons off. The UI reads it from `/api/config`, to hide the control or limit the custom time. A request with `at` gives up after 10 seconds with the usual `502`.

8. **Today's access rules apply to the past too** ([ADR 0007](0007-optional-sign-in-and-namespace-access.md)). Each graph is limited and masked for the user before it leaves the server, so the browser only compares what that user may see.

9. **A comparison draws the later graph, and vanished Flows with their earlier values.** Line width, labels, errors, mTLS and the issue counts all follow from that.
   - **"Hide low traffic" never hides a new, vanished or changed Flow.**
   - **"Show only problems" keeps its meaning**, so it can dim a new Flow that has no problem.
   - **A collapsed namespace's merged edge** shows how many of its Flows are new, vanished or changed. Its summed rate gets no class, because a rise and a fall can cancel out. The same goes for a hop through a Service (ADR 0009).

## In the UI

- **Time control:** Now, 15m, 1h, 24h or a custom time, next to the refresh control on the Graph tab. The Overview tab always shows the present.
- **Auto-refresh is off** in both modes, and a label shows the time in the viewer's time zone, with its UTC offset. "Now" returns to the live graph.
- **A comparison's later side is the moment it was opened**, or a second chosen time. The two must be at least 5 minutes apart, or their windows would overlap. A link that breaks this, or has them in the wrong order, opens with a message instead of a comparison.
- **Links carry exact times**, `?at=` for the viewed time and `&compare=` for the earlier one. "1h" becomes a time when clicked, so a link in a postmortem keeps showing the same moments, as long as they are within the history limit and Prometheus' retention. After that it says the time is out of reach. These links always name the source; today's leave Beyla out.
- **One layout holds the Flows of both graphs**, so a vanished Flow and its Workload still have a place.
- **Each class has a sign and a word, not only a colour:** `+` new, `−` vanished, `↑` or `↓` changed, with legend entries and counts in the header. Dashes keep meaning plaintext.
- **The Flow detail shows both rates and both queries.** In a past query every selector has PromQL's `@` modifier, so a pasted query returns the same moment. Masked Flows still have no query.
- **The namespace picker covers the viewed times.** `/api/namespaces` accepts `at` as well, with the same limits, because it lists Istio namespaces from the last 15 minutes only. A comparison offers the namespaces of both times.

## Evidence

Measured on 2026-12-30 with Prometheus 3.14.0 and generated Beyla series, scraped every 15 seconds.

Steady Flows with randomly timed requests, compared with themselves 10 minutes later. Every mark is a false one:

| Average rate | `1m`: new or vanished | `1m`: changed 2× | `5m`: new or vanished | `5m`: changed 2× |
|---|---|---|---|---|
| 0.02 requests/s | 61.1 % | 19.2 % | 0.4 % | 34.8 % |
| 0.1 requests/s | 2.5 % | 38.2 % | 0 % | 2.0 % |
| 0.5 requests/s | 0 % | 3.8 % | 0 % | 0 % |
| 2 requests/s and above | 0 % | 0 % | 0 % | 0 % |

- **A factor of 2 marks regular jobs, 3 doesn't.** In a simulation of a job running 30 seconds every 4 minutes, two random moments differed by 2 times in 19 % of pairs, and never by 2.5 times or more.
- **Age doesn't change the cost on local storage.** Over about 5,000 series, the all-namespaces query took 32 ms now and 34 ms for 24 hours ago. With `5m` it took 39 ms and 42 ms.
- **The 5-minute lookback doesn't keep a stopped Flow alive**, unlike #127 feared. It applies to plain selectors, not to `rate(...[1m])`: a stopped series left the `1m` result within a minute, while a plain selector still returned it after 4 minutes. It does apply to the kube-state-metrics lookups, which only affect Workload kinds and requests rejected by a waypoint.

Not measured: Thanos, Mimir or other remote storage (cost, or support for `@`), real traffic, and the 1 KiB/s minimum, which is an estimate.

## Consequences

- **A Flow that just stopped takes up to 5 minutes to count as vanished**, and its rate falls gradually until then. After a deploy, wait 5 minutes before comparing.
- **Jobs that run less often than every 5 minutes still show as new or vanished.** With a job every 10 minutes, that was half of all random pairs. Nothing marks such a Flow as periodic.
- **A doubling isn't marked by default.** An operator who wants it sets `changeFactor: 2` and accepts more false marks.
- **Requests a waypoint rejected are shared evenly between a Service's Workloads**, so a rollout that adds or removes one can show new, vanished or changed Flows without a change in callers. Not with `services=true`, where they end at the Service (ADR 0009).
- **Rates in a comparison differ from the live graph**, since they average 5 minutes instead of 1. The UI has to say so.
- **"Vanished" means no traffic was seen.** KubeLynx can't tell a deleted Workload from a quiet one.
- **A partial gap still misleads.** If Beyla was down on one node, that node's Flows look vanished. Decision 6 only catches a source with no data at all.
- **A change in telemetry looks like a change in traffic.** Adding an Istio waypoint replaces TCP Flows with HTTP ones, so they show as vanished and new.
- **Under `mask`, a caller from another namespace that appears or disappears may only show as "changed", or not at all.** All of them share the "Other namespaces" node.
- **A Team that gains a namespace also sees its past**, up to the history limit. Rules match names only, so that includes the traffic of an earlier owner of a reused name. Where that matters, lower `historyLimit`.
- **The source picker only offers sources that have data now**, so a mesh that was removed can be viewed only through a link that names it.
- **Changes in errors or mTLS get no class.** The Flow detail shows both sides, and a class can be added later.

## Alternatives considered

- **A comparison made by the server** (`/api/topology/diff`). One call, and usable from scripts, but a second response shape to maintain. The UI needs both full graphs anyway, for the layout and the Flow detail.
- **`1m` for comparisons too.** The numbers would match the live graph, but the table above shows the noise.
- **A longer window, such as `15m`.** Calmer still, but it hides what happened just after a deploy, the main reason to compare.
- **Any edge that appears or disappears, ignoring its rate.** Simpler, but misses Flows that went idle.
- **Range queries, to find when each Flow changed.** They answer a better question, but their cost grows with the time covered. That is a separate decision.
- **Storing snapshots in KubeLynx.** They would outlive Prometheus' retention, but KubeLynx keeps no storage ([ADR 0007](0007-optional-sign-in-and-namespace-access.md)).

## Building it

Three pull requests, each useful without the next:

1. `at` and `window` in the API, with the limits and the "no data" answer.
2. The time control and past views.
3. Comparisons, with the README example "what changed since 14:00". The comparison is a pure function in `web/src/lib`, tested on pairs of ready-made graphs.
