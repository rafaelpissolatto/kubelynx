# Troubleshooting

## What the UI shows

| Message | What it means | Fix |
| --- | --- | --- |
| **Prometheus unreachable.** failed to query prometheus | The backend can't query Prometheus | [Prometheus unreachable](#prometheus-unreachable) |
| **No traffic data found.** No namespace appears in Prometheus's Beyla (…) or Istio (…) metrics… | Prometheus answers, but has no flows from either source | Check that [Prometheus scrapes one of them](../install.md#is-it-working) |
| No workload traffic observed in "default" yet. | There's data, but not for this namespace, source and protocol | Choose **All namespaces** and the **All** protocol, then see [No traffic in a busy namespace](#no-traffic-in-a-busy-namespace) |
| No namespaces observed yet. (namespace picker) | Neither Beyla's nor Istio's metrics name a namespace | [Is it working?](../install.md#is-it-working) |
| Couldn't load the cluster overview. | The same failure as "Prometheus unreachable", on the Overview tab | [Prometheus unreachable](#prometheus-unreachable) |
| No flows observed cluster-wide right now. | No flows for this source in the last minute | [Is it working?](../install.md#is-it-working) |
| Couldn't load traffic history. / No traffic history for this source. | The charts' range query failed, or returned nothing | If the graph works, wait a few minutes for history to build up. Otherwise, as for the graph |
| Refresh failing · showing data from 14:05 | It worked before, and the latest refresh failed | [Prometheus unreachable](#prometheus-unreachable) |
| sign-in required | Sign-in is on, and the request didn't come through the login proxy with a user | [Sign-in required](#sign-in-required) |
| you don't have access to every namespace in this request | Access rules are on, and the view includes a namespace that isn't yours. It also happens on opening the UI without the `default` namespace | Pick one of your namespaces |
| invalid source "x" (valid: beyla, istio) / invalid protocol "x" (valid: all, http, grpc, tcp) | A mistyped `?source=` or `?protocol=` in the URL | Correct the URL |

## Prometheus unreachable

The backend got an error from Prometheus and answered `502`. Its log has the reason (`kubectl logs -n kubelynx deploy/kubelynx`). The usual causes:
- a wrong `prometheus.url`
- a NetworkPolicy blocking egress
- a `401`/`403` because the bearer token or Basic-auth Secret is missing or wrong

The startup log's `prometheus_auth` field shows which auth mode is active.

## Sign-in required

**With `auth.mode: proxy`**, the UI says "You're not signed in". The backend log says why, as `sign-in refused reason=… remote_addr=…`:

- **the connection isn't from a trusted proxy:** `remote_addr` isn't in `auth.proxy.trustedProxies`. If it's your proxy's, add it. `127.0.0.1` is a `kubectl port-forward`, which skips the proxy: open KubeLynx through the proxy instead.
- **the proxy sent no X-Forwarded-User header:** check the proxy's settings, and `auth.proxy.userHeader`.
- **the request has more than one … header:** the proxy adds its header next to one the client sent. Make it replace the client's.

**With `auth.mode: oidc`**, a page says what went wrong, and the log says why, as `sign-in failed reason=…`:

- **asking the identity provider for its settings: …** the pod can't reach `auth.oidc.issuerURL`: check DNS, egress rules, and `auth.oidc.ca` for a private certificate authority. If it says the issuer *did not match*, copy the provider's own spelling, trailing slash included. KubeLynx tries again on the next sign-in, without a restart.
- **the identity provider refused the code or the client secret:** the Secret holds the wrong value, or the redirect URI registered there isn't `<publicURL>/auth/callback`.
- **this browser has no sign-in with that state:** KubeLynx was opened at another address than `auth.oidc.publicURL`, or the sign-in took more than 15 minutes.
- **the ID token has no "email" claim:** have the provider send it, or set `auth.oidc.usernameClaim`.
- **the user is in too many groups …**, or no teams in the user menu: see the [notes per provider](../install.md#built-in-sign-in).

If someone is signed in but sees too little:

- **The menu with their name** in the header shows their teams. `GET /api/me` shows the same. With `oidc`, a change to their groups applies after they sign out and in again.
- **"No namespaces are assigned to you"** means no team lists them, by user or by group, and `defaultNamespaces` is empty.
- **An "Other namespaces" box** in the graph stands for traffic to or from namespaces they have no access to.

## No traffic in a busy namespace

- **Check the source:** `GET /api/sources` lists only the sources that have data. Beyla needs `beyla_network_flow_bytes_total`; Istio needs `istio_requests_total` or `istio_tcp_*`.
- **Check the namespace:** with Istio, only namespaces enrolled in the mesh produce series.
- **Run the edge's PromQL yourself:** select any flow to see it, and run it in Prometheus.

## Other symptoms

**Istio workloads show `Kind: —`.**
The kind comes from kube-state-metrics ([how](../architecture/telemetry-sources.md#workload-kind-from-kube-state-metrics)). Check that `kube_replicaset_owner` and `kube_pod_owner` exist in Prometheus, and that kube-state-metrics is scraped with `honor_labels: true`. Without it, the real namespace ends up in `exported_namespace` and nothing matches. Bare Pods, Argo Rollouts and CronJob Jobs never get a kind.

At the `debug` log level (`logLevel: debug` in the chart, or `-log-level debug`), the backend logs `owner-kind lookup matched no workload` when the lookup found no kind for any workload in the graph. It doesn't log it when only some kinds are missing.

**With Istio, a waypoint node sits between two workloads in the TCP view.**
That's expected. ztunnel reports each hop (`frontend → waypoint`, `waypoint → backend`) separately. The HTTP/gRPC edge from the waypoint's metrics goes directly from `frontend` to `backend`.

**Requests denied by an AuthorizationPolicy don't show as errors.**
The waypoint rejects them before picking a backend, so Istio records the destination Workload as `unknown`. KubeLynx counts them on the Workloads behind the destination Service, so the edge stays and shows the `403`s under its outcomes. 4xx responses never count as errors, though (#136 asks whether policy denies should).

If the edge still goes quiet, KubeLynx couldn't find the Service's Workloads. Check that kube-state-metrics is scraped with `honor_labels: true` and exports `kube_endpointslice_endpoints` (the `endpointslices` collector) and `kube_pod_info`, and that the Service has endpoints.

At the `debug` log level (`logLevel: debug` in the chart, or `-log-level debug`), the backend logs `Service lookup matched no workload` when the lookup found no Workload for any of the Services it asked about. It doesn't log it when only some Services are missing.

**The backend logs a flow-series budget warning.**
`beyla_network_flow_bytes_total` has more series than `--flow-series-budget`, usually because the [Beyla cardinality profile](beyla-cardinality.md) isn't applied.
