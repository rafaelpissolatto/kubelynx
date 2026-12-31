# Optional sign-in, and access rules per namespace

KubeLynx gets optional sign-in, and optional rules on top of it that limit each **Team** to its own namespaces while **Admins** see all of them. Until now anyone who could reach the Service saw everything, and a login proxy in front could only let people in or keep them out.

**Both parts are disabled by default, each with its own switch. This is a requirement.** Sign-in is `auth.mode: none` and access rules are `auth.access.enabled: false`. Upgrading without setting any `auth` value changes nothing in the API, the UI or the rendered chart.

| Sign-in | Access rules | Result |
|---|---|---|
| off (default) | off (default) | As before: anyone who can reach KubeLynx sees everything |
| on | off | Any signed-in user sees everything |
| on | on | Admins see everything, Teams see their namespaces, anyone else sees `defaultNamespaces` |
| off | on | Refuses to start: there is no user to apply the rules to |

This reopens the "no built-in authentication" decision in #1 (user story 18) as an opt-in. Its reasoning still holds for operators who already have ingress auth, so the default stays off and `proxy` mode works with the login proxy they have.

Status: built. The rules (#156), `proxy` (#157), the UI for both (#159) and `oidc` (#158).

## Decisions

1. **The far end of a Flow that leaves a Team's namespaces is masked.** A Flow is returned when *either* end is in the requested namespaces, so without this a Team limited to `payments` would read the names of Workloads in `orders`. With `otherNamespaces: mask`, the default, the Flow stays and its far end becomes a single "Other namespaces" node. `show` keeps the real name, for organisations where names aren't sensitive and "who is calling me?" matters more. The default is the one that reveals less, so showing other teams' names is always a deliberate choice.
2. **Three sign-in modes.** `none`; `proxy`, which trusts user and group headers from a login proxy at a configured address; and `oidc`, where KubeLynx signs users in itself.
3. **Rules deny by default.** A signed-in user who matches no Team or Admin entry gets `defaultNamespaces`, which is empty unless set. Someone in several Teams gets all of their namespaces combined.
4. **A namespace pattern is an exact name, or a prefix ending in `*`.** `payments-*` matches `payments-eu` but not `payments`.
5. **`oidc` sessions are kept in memory.** The cookie holds only a random ID.
6. **Changes apply at known moments.** A rule change rolls the pod, as the port files do. A group change in the identity provider applies at the next sign-in with `oidc`, where a session lasts 8 hours by default, and on the next request that carries the new headers with `proxy`.
7. **`oidc` uses `github.com/coreos/go-oidc`** to verify tokens, with `golang.org/x/oauth2` for the code exchange.

Rules are enforced in the backend. Hiding namespaces only in the UI would leave `/api/topology?namespace=all` open to anyone.

## Consequences

- **"A node is always a Workload" gets one exception**, the "Other namespaces" node. `CONTEXT.md` defines it. ADR 0009 adds two more, Services and external hosts.
- **Masking happens before Flows are aggregated**, so rates, mTLS share and error outcomes still add up. A masked Flow carries no `query`, because its PromQL names the hidden Workload.
- **A masked Flow still shows something:** that traffic exists, its direction, protocol, port and rate.
- **A Team can't tell which namespace is calling it** under `mask`. It has to ask an Admin, or the operator sets `show`.
- **A restart signs everyone out** in `oidc` mode, and so does any upgrade or rule change, since both roll the pod. This also relies on the single replica that [ADR 0001](0001-single-image-packaging.md) fixes; more replicas would need shared sessions.
- **A user removed from a group keeps access until their session ends**, up to 8 hours by default. Restarting the pod ends every session at once.
- **`proxy` mode is only as safe as its trusted addresses.** Anyone who can connect from one can claim to be an Admin, so the docs must pair it with a NetworkPolicy.
- **`oidc` mode adds a second outbound connection.** KubeLynx has only ever called Prometheus; it will also call the identity provider.
- **Three more modules and 0.34 MB.** `go-oidc` v3.22.0, `x/oauth2` v0.38.0 and `go-jose` v4.1.8 grow the stripped linux/amd64 binary, without the UI, from 12.16 MB to 12.51 MB (2.8 %), whichever mode is set. Measured on 2026-12-26 with a stub that does discovery, the code exchange and token verification.

## Alternatives considered

- **Dropping Flows that leave a Team's namespaces.** The graph would then claim there is no traffic when there is.
- **`show` as the default.** More useful for debugging, but an operator who never read about the setting would be exposing other teams' Workload names.
- **Selecting namespaces by label.** Needs Kubernetes API access, which KubeLynx deliberately doesn't have. Reading Kubernetes RBAC is out for the same reason.
- **Sessions in a signed or encrypted cookie.** They would survive a restart, but need a key to manage, and a user in many groups can exceed the 4 KB cookie limit.
- **Verifying tokens by hand.** [ADR 0005](0005-prometheus-credentials-from-files.md) turned down a library to save modules and binary size, but that replaced about 30 lines of simple code. Token verification covers signatures, key rotation, and issuer, audience and expiry checks, and a mistake there lets someone in.
- **Local usernames and passwords, or editing Teams in the UI.** Both need storage, and KubeLynx keeps none. Rules live in Helm values, where they can be reviewed in Git.
