# Migration table loss

`compareMigrationTables` compares caller-normalized, complete before and after
schema table inventories and reports one `removed-table` diagnostic for each
missing table, with migration source coordinates. It reuses `MigrationSource`
from `migration-column-delta.ts` and remains internal to `@ctr/evidence`; shared
exports, manifests and UI are unchanged.

Identities use exact, case-sensitive `(schema, table)` tuples. Same-named tables
in distinct schemas remain distinct, and tables with no reported columns are
included because inventories list table identities directly rather than column
rows. Column changes and constraint checks remain in separate helpers.

Renames are never inferred. Explicit rename mappings may target the same schema
or a different schema, must reference existing `before` and `after` endpoints,
and must form an unambiguous one-to-one mapping. Self-renames, duplicate
sources, duplicate targets and targets colliding with surviving unrenamed tables
throw rather than guess. Symmetric name swaps (`a -> b` and `b -> a`) are valid
when both endpoints participate in the mapping. Mapped tables are not reported
as dropped.

Both inventories must declare `complete: true`. A complete empty head inventory
is valid and reports every unmapped `before` table as removed; an incomplete
head or base inventory throws. Malformed, duplicate, conflicting or oversized
inputs throw rather than emit misleading results.

Input limits:

- At most 10,000 tables in `before`, 10,000 tables in `after`, and 10,000
  entries in `renames`.
- Schema and table identifiers must be non-blank strings of at most 256
  characters with no ASCII control characters.
- `sources` must contain between 1 and 100 unique `{ path, line }` entries, with
  paths of at most 512 characters matching `[A-Za-z0-9_./-]+` (no empty, `.` or
  `..` segments) and positive safe-integer line numbers.

Output is deterministic and independent of input order: diagnostics sort by
`(schema, table)` and source locations sort by `(path, line)`. Inputs are not
mutated. No SQL parsing, I/O or database execution is performed.

Provenance reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`. This helper does not prove that an external
tool, CI check, migration or database test ran. Callers remain responsible for
inventory completeness, identifier normalization, rename accuracy and source
relevance.
