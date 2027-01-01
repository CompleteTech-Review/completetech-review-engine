# Model prompt template partial cycle detection

`compareModelTemplatePartialCycles` compares base and head caller-parsed prompt template graphs to detect newly reachable recursive partial expansion. Each template supplies a stable identifier, source location, and explicitly resolved include edges (`unconditional`, `conditional`, or `dynamic`) with source locations. Declared entry points define reachability roots.

## Semantics

- Only explicitly resolved `unconditional` include edges whose targets exist in the snapshot participate in reachability and strongly connected component (SCC) cycle detection.
- Each cyclic SCC in `head` is emitted with a deterministic shortest closed path (for example, `['leaf', 'leaf']` for a self include or `['a', 'b', 'a']` for a two-file loop), its sorted members, edge source locations, and a shortest entry path when reachable.
- Comparing `base` and `head` distinguishes four classifications:
  - `new-cycle`: reachable in `head` and not present as a cyclic SCC in `base`.
  - `existing-cycle-exposed`: present as an unreachable cyclic SCC in `base` and newly reachable in `head` via an entry edge.
  - `already-reachable`: present and reachable in both `base` and `head`.
  - `unreachable`: present in `head` but not reachable from any declared entry point.
- Repeated acyclic includes (such as diamond graphs) are not cycles and produce no cycle findings.
- `conditional` and `dynamic` includes are treated as uncertain and emitted as diagnostics with `status: 'uncertain'`. Missing targets and unknown entry points are likewise reported as uncertain diagnostics.
- Output ordering is invariant under input permutations of templates, includes, and entry points.

## Bounds and non-goals

Inputs must be plain decoded data with only the documented keys; extra fields (such as prompt bodies) are rejected as `inconclusive`. The helper enforces strict limits on template count, include counts, entry points, string lengths, and total graph traversal steps using iterative SCC and BFS algorithms. It does not render prompts, expand prompt bodies, make model calls, change public schemas, or record token billing.

## Evidence ceiling

All results and diagnostics carry `evidenceLevel: 'model_inferred'`, matching the existing ModelGuard Tier 0 evidence ceiling (without CI execution or verified sandbox evidence). The helper does not authenticate caller-supplied template inventories, execute a template engine, or claim runtime verification.
