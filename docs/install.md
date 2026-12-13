# Install

## Prerequisites

- **Prometheus** (or a Prometheus-compatible API such as Thanos, Mimir or OpenObserve) reachable from the cluster.
- **At least one telemetry source** writing to it:
  - [Grafana Beyla](https://grafana.com/docs/beyla/) network metrics (`beyla_network_flow_bytes_total`). Apply the [cardinality profile](operations/beyla-cardinality.md) so it doesn't grow a series per connection.
  - [Istio](https://istio.io/) telemetry (`istio_requests_total`, `istio_tcp_*`). HTTP/gRPC metrics need a waypoint in ambient mode.
- **Optional: kube-state-metrics**, scraped with `honor_labels: true`, so Istio workloads show their kind ([details](architecture/telemetry-sources.md#workload-kind-from-kube-state-metrics)).

## Install with Helm

KubeLynx ships as a single container image: the Go backend serves the API and the embedded frontend ([ADR 0001](adr/0001-single-image-packaging.md)). The Helm chart installs one Deployment and one Service. Each release publishes both to GHCR under the same version: chart `X.Y.Z` runs image `ghcr.io/rafaelpissolatto/kubelynx:X.Y.Z`. Pick a version from the [releases page](https://github.com/rafaelpissolatto/kubelynx/releases).

```sh
helm install kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z \
  -n kubelynx --create-namespace \
  --set prometheus.url=http://prometheus-operated.monitoring.svc:9090
kubectl port-forward -n kubelynx svc/kubelynx 8080:80   # then open http://localhost:8080
```

## Install from a checkout

To install from a checkout, point Helm at the local chart. A checkout's chart is unreleased (`appVersion` `0.0.0-dev`), so it has no image of its own and won't render until you set `image.tag`. In the dev cluster, `make deploy-kubelynx` builds the local code and sets it for you. Elsewhere, pass a published version, and make sure that image accepts every flag the checked-out chart passes:

```sh
helm install kubelynx ./charts/kubelynx -n kubelynx --create-namespace \
  --set image.tag=X.Y.Z \
  --set prometheus.url=http://prometheus-operated.monitoring.svc:9090
```

## Prometheus authentication

If your Prometheus (or Thanos/Mimir) needs a bearer token, put it in a Secret and reference it. It's mounted as a file and re-read on every request, so rotating the Secret needs no restart:

```sh
kubectl create secret generic prom-token -n kubelynx --from-literal=token=<token>
helm upgrade kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z -n kubelynx --reuse-values \
  --set prometheus.bearerToken.existingSecret.name=prom-token
```

If it needs HTTP Basic auth instead (OpenObserve, Grafana Cloud, or a Prometheus behind an auth gateway), put the password in a Secret and set the username. The password is mounted the same way, so rotation needs no restart. Bearer and Basic auth can't both be set, and the chart refuses to render with only one of `username` and `existingSecret.name`:

```sh
kubectl create secret generic prom-basic-auth -n kubelynx --from-file=password=./password
helm upgrade kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z -n kubelynx --reuse-values \
  --set prometheus.basicAuth.username=root@example.com \
  --set prometheus.basicAuth.existingSecret.name=prom-basic-auth
```

## Tuning ports

To tune which TCP ports keep their own edge, or which ports count as HTTP/gRPC, set them inline. The chart writes them to a ConfigMap and mounts it for the matching flag, and the pod restarts when they change. A list you set replaces the built-in one, so include every port you want:

```sh
helm upgrade kubelynx oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z -n kubelynx --reuse-values \
  --set-json 'cardinality.tcpPortAllowlist={"tcp":["80","443","8080","5432"]}' \
  --set-json 'protocol.ports={"http":["80","8081"],"grpc":["50052"]}'
```

## All values

Every value, with its default, is in the [chart values reference](../charts/kubelynx/README.md). To see them for one release, run `helm show values oci://ghcr.io/rafaelpissolatto/charts/kubelynx --version X.Y.Z`.

## Security

KubeLynx needs **no Kubernetes RBAC**: it only talks to Prometheus, so the chart creates no ServiceAccount, Role or ClusterRole and mounts no API token into the pod. It also has **no authentication of its own**. Before exposing it beyond the cluster network, put it behind your ingress auth or a NetworkPolicy.

The full model is in [architecture/security.md](architecture/security.md).
