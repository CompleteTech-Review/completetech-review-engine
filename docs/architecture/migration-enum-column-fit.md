# Migration enum column fit

`compareMigrationEnumColumnFit` is an internal offline comparator that checks
retained columns switching between two different named database enum types. It
reuses the column identity, explicit rename model and migration source
coordinates from `migration-column-delta`, along with the schema-qualified enum
type and label shapes from `migration-enum-label-loss`.

For each retained column (matched by exact schema, table and column identity, or
by an explicit same-table rename), when the column's before and after enum types
have different exact, case-sensitive schema-qualified names, the comparator
checks whether every explicit label declared on the before enum type is also
present in the after enum type. This check runs even when neither enum type's
own declaration changed between the snapshots. Label matching is case-sensitive
and ignores label order; extra labels on the replacement type do not produce
diagnostics.

Diagnostics are emitted as `enum-column-label-loss` entries, sorted
deterministically by affected column `(schema, table, column)` with `lostLabels`
sorted in code-unit order and `sources` sorted by `(path, line)`. When a column
is explicitly renamed, the diagnostic carries `column` (the before identity) and
`renamedTo` (the after identity). If two columns share the same enum type and
both switch to a narrower type, each affected column produces its own
diagnostic.

## Input assumptions and limits

- Both `before` and `after` snapshots must set `complete: true` and supply
  caller-normalized column and enum inventories. Incomplete, malformed,
  duplicate or oversized input throws rather than returning an empty result.
- Every enum type referenced by a column in a snapshot must be declared in that
  snapshot's `enums` array; a missing definition throws `missing enum definition`.
- Each snapshot is limited to 10,000 columns, 10,000 enum types and 10,000 total
  labels. Identity parts and labels must be non-empty trimmed strings up to 256
  characters with no ASCII control characters.
- Explicit renames must stay within the same schema and table, map an existing
  before column to a distinct existing after column, and avoid duplicate or
  colliding targets.
- Source references follow `migration-column-delta` limits: 1 to 100 unique
  path and positive integer line pairs, with safe relative paths up to 512
  characters.
- Inputs are never mutated and the helper performs no SQL execution or I/O.

## Exclusions

This helper intentionally excludes stored user data inspection, cast or rewrite
expression inference, SQL execution, and same-type enum label removal. When a
retained column stays on the same schema-qualified enum type name, no diagnostic
is emitted; same-type label removals are handled separately by
`compareMigrationEnumLabels`. Provenance sets a maximum evidence level of
`static_tool`; it does not prove a tool ran or authorize an evidence assignment.
