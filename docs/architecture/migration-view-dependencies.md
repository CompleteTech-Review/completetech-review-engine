# Migration view dependencies

`compareMigrationViewDependencies` detects retained views whose declared
base-column dependencies disappear during a migration. It accepts complete,
caller-normalized before and after column inventories, explicit column renames,
migration source coordinates, and complete before and after caller-resolved
view-to-column dependency edges.

This helper compares a view's declared **base-column dependencies**, not the
view's own output columns. It emits `broken-view-column-dependency` diagnostics
distinct from column-delta diagnostics (`removed-column`,
`tightened-nullability`).

## Identity and rename handling

Column inventory validation, completeness checks, source path validation and
sorting, and explicit rename handling are delegated directly to
`compareMigrationColumns` from `migration-column-delta.ts`:

- Identities are exact, case-sensitive `(schema, view)` and
  `(schema, table, column)` tuples, so same-named objects in different schemas
  remain distinct.
- Replacements are never inferred. An explicit same-table rename in `renames`
  resolves the original column to its renamed target in `after`, so a retained
  dependency on that renamed column is not reported as missing.
- When a column is dropped alongside an unmapped new column, the original column
  is treated as removed and retained dependencies on it are reported.

## Reporting rules

A `broken-view-column-dependency` diagnostic is reported only when all of the
following hold:

1. The `(view, dependsOn)` edge is present in both `beforeDependencies` and
   `afterDependencies` (the dependency is retained).
2. The `dependsOn` column existed in `before.columns` (it previously resolved).
3. `compareMigrationColumns` reports the `dependsOn` column as `removed-column`
   after applying explicit renames (it now fails).

Updated view definitions that drop the edge, removed views with no remaining
edge, newly added edges, and edges that did not resolve in `before` are not
reported. Diagnostics include the affected `view`, base `column`, and sorted
migration `sources`.

## Validation and bounds

Both column inventories and both dependency inventories must declare
`complete: true`. Incomplete, malformed, sparse, duplicate or oversized inputs
throw instead of producing potentially misleading results:

- At most 10,000 entries in each column inventory, rename list, and dependency
  edge list.
- Schema, view, table and column identifiers must be non-blank strings of at
  most 256 characters with no ASCII control characters.
- Duplicate `(view, dependsOn)` edges within either dependency inventory throw
  `conflicting dependency edge`.
- Source references inherit `migration-column-delta.ts` bounds (1 to 100 unique
  `{ path, line }` coordinates, normalized relative paths up to 512 characters,
  positive safe-integer line numbers).

Output is deterministic and independent of input order, inputs are not mutated,
and no database access, SQL parsing or I/O is performed.

## Scope and limits

Provenance reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`. This standalone helper is internal to
`@ctr/evidence` and is not yet wired into runtime execution, manifests, or UI.
Callers remain responsible for resolving view dependencies, normalizing
identifiers, establishing completeness and verifying migration source
relevance. No live database test or SQL execution was performed.
