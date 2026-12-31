# Migration generated expression drift

`analyzeMigrationGeneratedExpressionDrift` extends offline migration review beyond
generation mode changes by comparing caller-normalized generation expression
identities on retained generated columns whose storage mode (`stored` or `virtual`)
is unchanged. It reuses `ColumnIdentity`, `ColumnDefinition` and `MigrationSource`
from `migration-column-delta.ts` and `GeneratedColumnMode` from
`migration-generated-columns.ts`. Identities use exact, case-sensitive schema,
table and column names; same-named columns in different schemas remain distinct.

## Diagnostics

Only retained columns (present in both inventories, either at the same exact
identity or linked by an explicit one-to-one rename within the same schema and
table) are evaluated:

- `generated-expression-changed`: both sides report the same generated storage
  mode (`stored` or `virtual`), matching `normalizationVersion` values, and
  distinct opaque `expressionDigest` values.
- `generated-expression-unknown`: the comparison is inconclusive because of one
  of the following `reason` values:
  - `missing-observation`: either side lacks an observation entry.
  - `unknown-mode`: either side reports `generation: 'unknown'`.
  - `missing-expression-digest`: either side omits `expressionDigest`.
  - `missing-normalization-version`: either side omits `normalizationVersion`.
  - `incompatible-normalization-version`: the two sides use different
    `normalizationVersion` values.

Unchanged digests (including across explicit renames), ordinary columns
(`none -> none`), generation mode transitions (handled by
`analyzeMigrationGeneratedColumns`), newly added columns, and removed columns
emit no diagnostic.

## Input assumptions and limits

- Both `before` and `after` inventories must declare `complete: true`.
- Malformed, duplicate, conflicting or oversized inputs throw instead of emitting
  partial findings.
- Each inventory, observation list and rename list is bounded to 10,000 entries.
  Identifier parts and opaque `expressionDigest` values are non-empty, trimmed,
  free of control characters and at most 256 characters. `normalizationVersion`
  values follow the same rules with a 128-character limit. Source coordinates
  require 1 to 100 unique entries with validated relative paths (at most 512
  characters) and positive safe-integer line numbers.
- Renames are never inferred; they must stay within the same schema and table,
  reference existing endpoints and form an unambiguous one-to-one mapping.
- Expression digests and normalization versions are compared literally without
  folding case or whitespace; semantic equivalence is never inferred from
  formatting.
- Raw SQL expression bodies and caller-supplied `expressionDigest` values are
  never emitted in diagnostics, and extra runtime fields are ignored without
  mutating input objects.
- Diagnostics sort deterministically by full `before` column identity; source
  coordinates sort by path then line.
- SQL parsing and migration execution are out of scope.

## Provenance and integration

Provenance reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`. This ceiling does not imply that an external
tool or CI job ran. The module is internal to `@ctr/evidence` and is not
re-exported from shared package entrypoints or wired into runtime or DataGuard
execution. No live migration, SQL, CI or database test was performed.
