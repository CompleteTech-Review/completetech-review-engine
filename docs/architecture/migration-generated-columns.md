# Migration generated columns

`analyzeMigrationGeneratedColumns` compares caller-normalized generation modes across
complete before and after column inventories. It reuses `ColumnIdentity`,
`ColumnDefinition` and `MigrationSource` from `migration-column-delta.ts`. Identities
use exact, case-sensitive schema, table and column names; same-named columns in
different schemas remain distinct.

## Diagnostics

Only retained columns (present in both inventories, either at the same exact
identity or linked by an explicit one-to-one rename within the same schema and
table) are evaluated:

- `became-generated`: a column moves from `none` to `stored` or `virtual`, so it no
  longer accepts ordinary writes.
- `generated-storage-changed`: a column switches between `stored` and `virtual`
  generation modes.
- `generated-column-unknown`: either side has an explicit `unknown` mode or is
  missing metadata in the supplied observations.

Unchanged declarations (`none -> none`, `stored -> stored`, `virtual -> virtual`),
newly added columns, removed columns, and transitions back to `none` emit no
diagnostic.

## Input assumptions and limits

- Both `before` and `after` inventories must declare `complete: true`.
- Malformed, duplicate, conflicting or oversized inputs throw instead of emitting
  partial findings.
- Each inventory, observation list and rename list is bounded to 10,000 entries.
  Identifier parts are non-empty, trimmed, free of control characters and at most
  256 characters. Source coordinates require 1 to 100 unique entries with validated
  relative paths (at most 512 characters) and positive safe-integer line numbers.
- Renames are never inferred; they must stay within the same schema and table,
  reference existing endpoints and form an unambiguous one-to-one mapping.
- Diagnostics sort deterministically by full `before` column identity; source
  coordinates sort by path then line.
- Input objects are not mutated. Expression bodies are excluded from types and
  omitted from outputs, so extra runtime fields cannot leak into diagnostics.
- Identity sequences, default expressions, SQL parsing and migration execution are
  out of scope.

## Provenance and integration

Provenance reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`. This ceiling does not imply that an external
tool or CI job ran. The module is internal to `@ctr/evidence` and is not re-exported
from shared package entrypoints or wired into runtime or DataGuard execution. No
live migration, SQL, CI or database test was performed.
