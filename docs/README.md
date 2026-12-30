# KubeLynx documentation

**Using KubeLynx**
- [Install](install.md): a path for each starting point, checking that it works, Prometheus auth, sign-in and team access, port tuning
- [Configuration](configuration.md): backend flags, sign-in, access rules and defaults
- [Chart values reference](../charts/kubelynx/README.md), generated from `values.yaml`

**Running it well**
- [Beyla cardinality profile](operations/beyla-cardinality.md): keep Beyla's flow metrics from growing a series per connection
- [Troubleshooting](operations/troubleshooting.md)

**How it works**
- [Architecture overview](architecture/README.md): components, data flow, request lifecycle
- [Telemetry sources](architecture/telemetry-sources.md): what Beyla and Istio provide and how they map
- [Topology model](architecture/topology-model.md): Workloads, Flows, aggregation, mTLS and outcomes
- [HTTP API](architecture/api.md)
- [Frontend](architecture/frontend.md)
- [Security model](architecture/security.md)
- [Decisions (ADRs)](adr/)
- [Glossary](../CONTEXT.md)

**Contributing**
- [Development lab](contributing/development.md): kind cluster, make targets, local HTTPS
- [Releasing](contributing/releasing.md)
- [Security scanning](contributing/security-scanning.md)
- [Tech debt](tech-debt.md): known gaps we chose not to fix yet
