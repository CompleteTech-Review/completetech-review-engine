# dbt seed lineage projection

`projectDbtSeedLineage` consumes already decoded manifest node records and traverses `depends_on.nodes` from explicitly changed model IDs to seed nodes. A node is treated as a seed only when `resource_type === 'seed'` and it is referenced by its `unique_id`. Model names, seed names, aliases and relation names are never used to join records, so same-named artifacts in different packages remain distinct.

## Input assumptions and limits

The supported input shape is deliberately narrow: each node supplies a `unique_id`, a non-empty `resource_type` and, when dependency information is complete for a non-seed node, a `depends_on.nodes` array of unique IDs. Seed nodes are treated as leaf targets and do not need a `depends_on` object. Every entry in `changedModelIds` must resolve to a unique node with `resource_type === 'model'`.

An explicitly empty `depends_on.nodes` array means the supplied graph records no upstream dependencies for that node. A missing `depends_on` or `depends_on.nodes` on a visited non-seed node is reported as `incomplete-input`. References absent from `nodes` are reported as `unresolved-node`. Cycles are reported as `cycle` with a deterministic cycle slice while traversal continues along unrelated branches. Traversal uses an explicit stack (no call-stack recursion) and emits `traversal-limit` once `TRAVERSAL_LIMIT` is exceeded.

Bounds are fixed at 5,000 node records, 20,000 dependency edges, 512 characters per ID and 10,000 traversal steps.

## Deterministic output and evidence ceiling

When multiple routes reach the same `(model_id, seed_id)` pair (such as through a diamond), `projectDbtSeedLineage` preserves a single explanatory path chosen lexicographically by `node_ids`, independent of the order of `depends_on.nodes`. Child references are visited in sorted ID order, and returned `paths` and `diagnostics` are sorted deterministically.

Every result and path carries `evidenceLevel: 'model_inferred'`. It reflects only the supplied graph and does not prove that dbt ran, that CI passed, or that seed data was loaded or queried. The module stays internal to `@ctr/evidence` (no shared package export), performs no tool execution, leaves `projectDbtModelLineage` and source lineage unchanged, and never reads or returns seed data, rows, SQL or warehouse state.
