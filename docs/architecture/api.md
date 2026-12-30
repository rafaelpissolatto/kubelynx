# HTTP API

The backend serves JSON under `/api/`, plus `/healthz` and the embedded UI at `/`. Every endpoint is documented as `GET` (handlers don't check the method) and needs no authentication by default, see [security.md](security.md). An endpoint that needs Prometheus returns `502 failed to query prometheus` when Prometheus fails, and the UI shows "Prometheus unreachable".

**With sign-in on**, every `/api/` request without a user returns `401`, and responses carry `Cache-Control: no-store`. **With access rules on too**, a limited user gets only their namespaces, as noted per endpoint. Both are off by default, see [configuration.md](../configuration.md#sign-in-through-a-login-proxy).

## `GET /api/topology`

The graph, described in [topology-model.md](topology-model.md).

| Param | Default | Values |
|---|---|---|
| `namespace` | `default` | Comma-separated names, or `all` (the sentinel from `/api/namespaces`) |
| `protocol` | `all` | `all`, `http`, `grpc`, `tcp` |
| `source` | `beyla` | `beyla`, `istio` |

An invalid `protocol` or `source` returns `400`.

For a limited user:

- `all` means all of their namespaces. Naming any other one returns `403`, with the same text whether or not it exists. Leaving `namespace` out still means `default`, so it's a `403` if they don't have that one.
- With `otherNamespaces: mask`, Workloads outside their namespaces become one node, `{"id": "other-namespaces", "name": "Other namespaces", "namespace": "", "masked": true}`. A Flow to or from it has no `query`. With `show`, the Workloads they talk to directly keep their names.

```sh
curl 'localhost:8080/api/topology?namespace=mesh-backend&source=istio'
```

```json
{
  "nodes": [
    {"id": "mesh-backend/backend", "name": "backend", "namespace": "mesh-backend", "ownerKind": "Deployment"},
    {"id": "mesh-frontend/frontend", "name": "frontend", "namespace": "mesh-frontend", "ownerKind": "Deployment"}
  ],
  "edges": [
    {"source": "mesh-frontend/frontend", "target": "mesh-backend/backend", "protocol": "http",
     "rate": 5, "metric": "requests", "query": "sum(rate(istio_requests_total{…}[1m]))",
     "security": "mutual_tls", "errorRate": 5, "outcomes": {"2xx": 0, "5xx": 5}}
  ]
}
```

## `GET /api/timeseries`

Traffic history for the Overview charts, over the whole cluster. It uses the same source selector as `/api/topology`. For a limited user it counts only traffic with at least one end in their namespaces.

| Param | Default | Values |
|---|---|---|
| `source` | `beyla` | `beyla`, `istio` |
| `range` | `15m` | A Go duration between `5m` and `1h` |

A `range` outside 5m–1h, or one that isn't a duration, returns `400`; it isn't clamped. The step follows `--refresh-interval`, clamped to between 15s and 60s. Beyla returns one series (`bytes`, `bytes_per_second`). Istio returns `requests` (`requests_per_second`) and `latency` (`milliseconds`, p95).

```json
{"source": "istio", "range": "15m0s", "step": 15, "start": 1797125506, "end": 1797126406,
 "series": [{"id": "requests", "label": "Requests", "unit": "requests_per_second", "points": [{"time": 1797125506.63, "value": 5}]},
            {"id": "latency", "label": "p95 latency", "unit": "milliseconds", "points": […]}]}
```

## `GET /api/sources`

The sources that currently have data in Prometheus, plus the `default` the UI opens on: the only source with data, or `beyla` when both or neither have some. It doesn't change the endpoints above: there, an omitted `source` is always `beyla`.

```json
{"sources": ["beyla", "istio"], "default": "beyla"}
```

## `GET /api/namespaces`

The namespaces seen in Beyla's or Istio's metrics, plus the "all" sentinel. The UI echoes that sentinel back instead of hardcoding it. A limited user gets only their own namespaces.

```json
{"namespaces": ["demo-backend", "demo-frontend", "mesh-backend"], "all": "all"}
```

## `GET /api/protocols`

The values `?protocol=` accepts.

```json
{"protocols": ["all", "http", "grpc", "tcp"]}
```

## `GET /api/config`

Operator settings the UI needs ([ADR 0004](../adr/0004-runtime-config-endpoint.md)).

```json
{"refreshIntervalMs": 15000, "namespaceWarnThreshold": 6, "errorWarnPercent": 1, "errorCriticalPercent": 5}
```

## `GET /api/me`

The sign-in mode and who the user is: with a login proxy, their email if it sends one, otherwise their name; with built-in sign-in, the username claim. `limited` means access rules leave some namespaces out, and `hasNamespaces` is `false` when they leave out all of them. With sign-in off:

```json
{"mode": "none", "user": "", "limited": false, "hasNamespaces": true, "teams": []}
```

## `/auth/`, with `auth.mode: oidc` only

| Route | What it does |
|---|---|
| `GET /auth/login?return=/…` | Goes to the identity provider. `return` is where to land after signing in: a path on this site, otherwise it's `/` |
| `GET /auth/callback` | Where the provider sends the user back. Starts the session, or shows a page saying what went wrong |
| `POST /auth/logout` | Ends the KubeLynx session. `204`, or `403` from another site |

In this mode a `401` from `/api/` carries `KubeLynx-Sign-In: oidc`, which tells the UI it can go to `/auth/login`.

## `GET /healthz`

Returns `200 ok` while the process is up. It doesn't check Prometheus.
