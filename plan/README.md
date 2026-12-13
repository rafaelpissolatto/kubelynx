# Plans (in-flight work only)

A plan is how the lead persona hands a scoped slice of work to a senior (see [docs/agents/personas.md](../docs/agents/personas.md)). Plans live here only while the work is in flight.

**The PR that completes the work deletes the plan, keeping what's still worth knowing:**

- A decision, with the alternatives you rejected → a new or amended ADR in [`docs/adr/`](../docs/adr/).
- How something works, or facts verified against a real cluster → [`docs/architecture/`](../docs/architecture/).
- A known gap you chose not to fix → [`docs/tech-debt.md`](../docs/tech-debt.md).
- Code comments cite the ADR or architecture page, never a plan file or its `REQ-`/`TASK-` IDs. Those disappear with the plan.

## Template

One file per workstream, named `<type>-<slug>-<n>.md`, e.g. `feature-istio-source-1.md`.

```markdown
---
goal: <one line>
date_created: YYYY-MM-DD
owner: <github user>
status: 'Planned' | 'In progress'
persona: <which senior drives it>
---

# Introduction

Implements issue #N. What exists today, what this plan changes, which ADR it follows.

## 1. Requirements & Constraints

- **REQ-001**: <behavior that must hold>
- **SEC-001**: <security requirement>
- **CON-001**: <constraint>
- **GUD-001**: <convention to follow>
- **PAT-001**: <pattern to reuse>

## 2. Implementation Phases

| Task | Description | Done |
|---|---|---|
| TASK-001 | ... | |

## 3. Alternatives

- **ALT-001**: <option> — rejected because <reason>.

## 4. Acceptance Criteria

Copied from the issue, plus how each is verified.
```
