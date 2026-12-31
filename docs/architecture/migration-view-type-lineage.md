# Migration view type lineage

`traceMigrationViewTypeLineage` traces a changed base table column type through
caller-normalized column-level view projection edges to surviving view outputs
that explicitly project that column unchanged. It is an internal offline helper
in `@ctr/evidence` following the conventions of `migration-view-dependencies.ts`.

This helper does **not** parse or evaluate SQL, access a database, or claim
that any database engine accepted or rejected a migration.

## Input assumptions

Callers must supply:

- `changedColumn`: exact `(schema, table, column)` identity and distinct
  non-blank `previousType` and `nextType` strings.
- `projections`: `{ complete, edges }` where each edge specifies:
  - `from`: a schema-qualified table column (`kind: 'table'`) or view output
    column (`kind: 'view'`).
  - `to`: a schema-qualified view output column `(schema, view, column)`.
  - `kind`: one of `'passthrough'`, `'cast'`, `'computed'`, or
    `'missing-metadata'`.
- `sources`: 1 to 100 unique normalized relative `{ path, line }` coordinates
  matching the bounds in `migration-column-delta.ts`.
- `limits` (optional): traversal bounds `maxDepth` (default 32, max 64) and
  `maxVisits` (default 1,000, max 10,000).

Identifiers and type strings are exact, case-sensitive, non-blank strings of at
most 256 characters without ASCII control characters. Duplicate `(from, to)`
edges throw `conflicting projection edge`, and oversized edge lists (more than
10,000 edges) throw `invalid projection inventory`.

## Traversal and witnesses

Breadth-first traversal starts at the changed base column and follows **only**
`passthrough` edges (including multi-view chains and output aliases):

- `cast` and `computed` edges act as known barriers: traversal stops on those
  edges without recording uncertainty.
- `missing-metadata` edges stop traversal on that edge and record a
  `missing-metadata` uncertainty.
- Cycles are handled safely by tracking visited nodes, so every witness path is
  simple and traversal always terminates.
- In diamond graphs, each affected surviving view output is reported once with a
  deterministic shortest witness path (ties broken lexicographically by
  canonical output identity).

Output diagnostics and uncertainties are sorted deterministically and are
independent of input ordering. Inputs are never mutated.

## Uncertainty and provenance

The result distinguishes uncertainty from having no dependent outputs:

- `status: 'complete'` with `diagnostics: []` and `uncertainties: []` means the
  projection inventory was marked complete and no reachable edge hit missing
  metadata or a traversal bound.
- `status: 'uncertain'` includes structured entries in `uncertainties`:
  `incomplete-inventory`, `missing-metadata`, `depth-limit-exceeded`, or
  `visit-limit-exceeded`.

`provenance.maxEvidenceLevel: 'static_tool'` is assigned **only** when the
input supplies validated `sources` and `projections.complete === true`.
Incomplete projection inventories still report `validatorVersion: '1.0.0'`
without `maxEvidenceLevel: 'static_tool'`.

## Scope and limits

This module is internal to `@ctr/evidence` and is not exported from
`packages/evidence/src/index.ts` or wired into execution, UI, or policy.
Callers are responsible for resolving projection edges, normalizing
identifiers, establishing completeness, and verifying migration source
relevance. No live database test or SQL evaluation was performed.
