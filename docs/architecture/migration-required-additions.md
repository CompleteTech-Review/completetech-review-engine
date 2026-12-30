# Migration required column additions

`analyzeRequiredColumnAdditions` complements `compareMigrationColumns` by checking
newly added non-nullable columns on existing tables using caller-normalized, complete
before and after column inventories, explicit renames, and independently supplied
default and backfill safeguard observations.

It reuses `ColumnIdentity`, `ColumnDefinition` and `MigrationSource` from
`migration-column-delta.ts`, keyed by exact, case-sensitive schema, table and column
names. Different schemas are treated as distinct tables, so a column in one schema
never satisfies or hides a table or column in another. Columns added to newly created
tables (tables absent from the `before` inventory) are excluded.

Renames are never inferred. Explicit renames must remain within the same schema and
table, reference existing endpoints, and form an unambiguous one-to-one mapping; a
rename target cannot also represent an unchanged column, and explicit swaps are
allowed. A column present in `after` as a rename target or as an unrenamed column
from `before` is treated as existing rather than newly added. A new column that
reuses a renamed-away name is treated as an addition.

Only non-nullable additions on existing tables are evaluated; nullable additions are
ignored. For each non-nullable addition, caller-supplied observations declare
`hasDefault` and `hasBackfill` as `'present'`, `'absent'` or `'unknown'`:

- If either `hasDefault` or `hasBackfill` is `'present'`, no diagnostic is emitted.
- If both `hasDefault` and `hasBackfill` are explicitly `'absent'`, the helper emits
  `required-column-without-safeguard`.
- If neither is `'present'` and at least one is `'unknown'` (or no observation is
  supplied for that column), the helper emits `required-column-inconclusive`.

Missing evidence therefore stays inconclusive rather than producing a definitive
finding.

Both inventories must be complete. Incomplete, malformed, duplicate, conflicting or
oversized input throws instead of producing potentially misleading results. Duplicate
observations for the same column identity throw `conflicting observation` even when
their values match. Each inventory, rename list and observation list is limited to
10,000 entries, identifiers to 256 characters, and source references to 100 paths of
at most 512 characters and positive line numbers. Diagnostics are sorted by column
identity; source references are sorted by path and line. Input objects are not
mutated and the helper performs no I/O or SQL execution.

The caller must establish inventory completeness, identifier normalization, source
reference relevance, and the accuracy and independence of default and backfill
observations. Validator provenance is separate from diagnostics and records
`validatorVersion: '1.0.0'` and `maxEvidenceLevel: 'static_tool'`; it does not prove
that a tool ran, authorize an evidence assignment, or claim that a migration will
fail. Existing table row counts, default expressions, backfill semantics, triggers
and execution behavior are not analyzed.

This standalone helper is not exported from `@ctr/evidence` or integrated into the
runtime or DataGuard manifest. Runtime and tool-pack owners must establish trusted
provenance, pin and integrate sandboxed execution (including SQLFluff if used), and
validate the live path before claiming Tier 0 baseline execution. No live test or CI
review was performed.
