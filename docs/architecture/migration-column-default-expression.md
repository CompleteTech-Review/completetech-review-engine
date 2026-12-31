# Migration column default expression drift

`analyzeMigrationColumnDefaultExpression` compares caller-supplied canonical default
expression identities across complete before and after column inventories. It follows
the conventions of `migration-default-loss.ts` and reuses `ColumnIdentity`,
`ColumnDefinition`, and `MigrationSource` from `migration-column-delta.ts`. Identities
use exact, case-sensitive schema, table, and column names, so same-named tables in
different schemas remain distinct.

Each observation records one distinct `defaultState`: `present`, `explicit-null`,
`absent`, or `unknown`. When `defaultState` is `present`, the caller must supply a
`kind` (`constant`, `function`, `expression`, or `unknown`) and a bounded opaque
`canonicalId`. Non-present observations must not carry `kind` or `canonicalId`, and
omitted column observations are treated as missing metadata. Absence, explicit `NULL`,
and missing metadata remain distinct and are never coerced together.

Only retained columns (same identity or linked by an explicit one-to-one rename within
the same schema and table) where a default is `present` on both sides are compared.
If both `kind` and `canonicalId` match, no diagnostic is emitted even if display
formatting differed upstream. When either changes, a `default-expression-changed`
diagnostic reports structural drift with the column identity, optional `renamedTo`,
before/after kinds and canonical IDs, and sorted source coordinates. It does not claim
data loss, infer row contents, or evaluate whether a new expression is semantically
safer.

Renames are never inferred. Conflicting, ambiguous, cross-schema, cross-table,
self-referential, or dangling renames throw before any provenance is returned. Removed
defaults (`present` to `absent`), transitions involving `explicit-null` or missing
metadata, dropped columns, and added columns do not emit `default-expression-changed`.

Both inventories must be complete. Malformed, duplicate, conflicting, or oversized
inputs throw rather than returning partial diagnostics or `static_tool` provenance.
Each inventory, observation list, and rename list is bounded to 10,000 entries;
identifiers are bounded to 256 characters, canonical IDs to 1,024 characters, and
source references to 100 unique repository-relative paths of at most 512 characters
with positive safe-integer line numbers. Diagnostics sort by full column identity and
source references sort by path and line. The helper never mutates inputs, parses SQL,
performs I/O, or copies unknown fields (such as raw expressions) into its output.

Callers establish inventory completeness, normalized identifiers, canonical expression
identities, default state classification, and source relevance. Provenance reports
`validatorVersion: '1.0.0'` and `maxEvidenceLevel: 'static_tool'` only after all input
validation passes; it does not prove that an external tool ran. This internal offline
helper is not wired into package exports, runtime execution, UI, or policy. No live
migration, SQL, CI, or database test was performed.
