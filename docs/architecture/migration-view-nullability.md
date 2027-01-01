# Migration view nullability

`traceMigrationViewNullability` traces loss of a caller-normalized `not-null`
guarantee from changed base table columns through retained view columns that
directly project other columns. It is an internal offline helper in
`@ctr/evidence` following the input limits, evidence level, and provenance
conventions of `migration-view-type-lineage.ts`.

This helper does **not** connect to a database, parse or evaluate SQL, or emit
automatic migration advice.

## Input assumptions

Callers supply:

- `changedColumns`: 0 to 1,000 unique base table columns transitioning strictly
  from `previousNullability: 'not-null'` to `nextNullability: 'nullable'`.
- `beforeOutputs`: `{ complete, outputs }` listing caller-normalized prior
  nullability (`'not-null' | 'nullable'`) for retained view output columns (up
  to 10,000 entries).
- `correspondence`: explicit one-to-one `{ before, after }` mappings (up to
  10,000 entries) for renamed view output columns. When no explicit entry exists
  for an `after` output, lookup falls back to the identical `(schema, view,
column)` identity in `beforeOutputs`.
- `projections`: `{ complete, edges }` (up to 10,000 edges) where each edge
  specifies:
  - `from`: a schema-qualified table column (`kind: 'table'`) or view output
    column (`kind: 'view'`).
  - `to`: a schema-qualified view output column `(schema, view, column)`.
  - `kind`: one of `'direct'`, `'expression'`, `'outer-join'`, or `'unknown'`.
- `sources`: 1 to 100 unique normalized relative `{ path, line }` coordinates
  matching the bounds in `migration-column-delta.ts`.
- `limits` (optional): traversal bounds `maxDepth` (default 32, max 64) and
  `maxVisits` (default 1,000, max 10,000).

Identifiers are exact, case-sensitive, non-blank strings of at most 256
characters without ASCII control characters. Duplicate `(from, to)` edges throw
`conflicting projection edge`, duplicate correspondence endpoints throw
`conflicting correspondence`, duplicate changed columns throw
`duplicate changed column`, and non-loss transitions throw
`invalid nullability transition`.

## Traversal and reporting

Breadth-first traversal runs for each changed source column independently and
follows **only** `direct` projection edges:

- Changed sources are always returned in `changedSources` even when no view
  output is affected, and even when every output name and type stays unchanged.
- Each retained view output whose prior nullability is `'not-null'` is reported
  once per changed source column with its `previousOutput`, `output`, and a
  deterministic shortest simple `witness` path (ties broken lexicographically by
  canonical output identity).
- Outputs whose prior nullability is `'nullable'` (or absent from
  `beforeOutputs`) are not reported as losing a non-null guarantee and do not
  propagate non-null loss downstream.
- Cyclic definitions terminate cleanly because visited nodes are tracked per
  source column traversal.
- Shared upstream columns in diamond graphs produce identical shortest paths
  regardless of input edge order; multiple changed sources feeding the same
  view output each produce a separate sorted diagnostic.

Outputs are sorted deterministically and inputs are never mutated.

## Unsupported cases and uncertainty

The following cases are intentionally **unassessed** and never reported as safe:

- **`expression` edges**: SQL expressions (for example `COALESCE`, casts,
  arithmetic, or `CASE`) are not parsed or evaluated. Traversal stops on the
  edge and records `unassessed-expression`.
- **`outer-join` edges**: Outer join nullability depends on join predicates,
  keys, and query semantics. Traversal stops on the edge and records
  `unassessed-outer-join`.
- **`unknown` edges**: Unclassified or opaque transformations stop traversal
  and record `unassessed-transformation`.
- **Incomplete inventories**: When `beforeOutputs.complete` or
  `projections.complete` is `false`, `incomplete-inventory` is recorded and
  `provenance.maxEvidenceLevel: 'static_tool'` is omitted.
- **Traversal bounds**: Exceeding `maxDepth` or `maxVisits` records
  `depth-limit-exceeded` or `visit-limit-exceeded` instead of silently
  truncating results.
- **Database semantics and migration advice**: No live database connection,
  constraint evaluation, SQL parsing, or automatic rewrite guidance is
  performed.

## Provenance and scope

`provenance.maxEvidenceLevel: 'static_tool'` is assigned **only** when the
caller supplies validated `sources` and both `beforeOutputs.complete === true`
and `projections.complete === true`. Otherwise, `provenance` contains only
`validatorVersion: '1.0.0'`.

This module is internal to `@ctr/evidence` and is not exported from
`packages/evidence/src/index.ts` or wired into execution, UI, or policy.
