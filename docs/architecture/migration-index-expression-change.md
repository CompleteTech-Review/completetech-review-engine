# Migration index expression change comparison

`compareMigrationIndexExpressionChanges` is a bounded, offline comparator over
caller-normalized before and after index inventories. Alongside
`compareMigrationIndexColumnOrder`, it detects retained expression indexes whose
key computation changed without changing the index name, key count or referenced
column dependencies.

The caller supplies complete inventories annotated with a `normalizationVersion`
and explicit opaque `expressionId` values for each expression key. The helper
does not parse SQL, connect to a database, execute submitted expressions or echo
raw SQL text in diagnostics.

## Matching and classification

Indexes are matched by `(schema, table, name)` and keys are matched by positive
integer `ordinal`. Identical index names in different schemas are compared
independently, and unchanged expressions with different migration source
locations produce no finding.

Distinct diagnostic codes keep unrelated changes separate from a changed
expression computation:

- `index-expression-changed`: a retained expression key at the same ordinal has
  a different `expressionId` under the same `normalizationVersion`. Reports the
  `ordinal`, `beforeExpressionId`, `afterExpressionId`, `keyCount`,
  `sameColumnDependencies` and migration source coordinates using stable
  identifiers only.
- `index-key-reordered`: the same multiset of keys appears in a different order.
- `index-method-changed`: the index access method changed (for example `btree`
  to `hash`).
- `index-dropped`: an index present in `before` is absent in `after`.
- `index-key-kind-changed`: a key position transitioned between `expression` and
  `column`.

## Inconclusive inputs and bounds

- Incomplete inventories (`complete: false` on either side) emit
  `index-expression-inventory-incomplete` and suppress change findings.
- Different `normalizationVersion` values emit
  `index-expression-inconclusive` with `reason: 'normalization-version-mismatch'`
  and suppress change findings.
- Missing or invalid metadata (including missing `normalizationVersion`,
  schema/table/name, method, keys, column identifiers or `dependsOn` entries)
  emits `index-expression-inconclusive` with `reason: 'missing-metadata'`.
- Expression identifiers that do not match the opaque stable-identifier pattern
  (for example, raw SQL text containing spaces, quotes or parentheses) emit
  `index-expression-inconclusive` with `reason: 'invalid-expression-id'` without
  echoing the submitted text.
- Duplicate `(schema, table, name)` entries on the same side emit
  `index-expression-inconclusive` with `reason: 'ambiguous-identity'`.
- Duplicate `ordinal` values within an index emit
  `index-expression-inconclusive` with `reason: 'duplicate-ordinal'` and block
  comparison for that index identity.

Input inventories are bounded to 10,000 indexes, 64 keys per index, 64 column
dependencies per key and 100 source coordinates.

## Why this cannot establish a query plan regression

An `index-expression-changed` diagnostic only proves that the caller-supplied
expression identity changed for a retained index ordinal. It cannot establish a
query plan regression on its own because static inventory comparison does not
observe:

- actual query predicates or whether callers query the old or new expression;
- PostgreSQL planner statistics, table cardinality, selectivity or data skew;
- index bloat, cost settings, execution plans or runtime latency;
- whether the changed expression is intentionally aligned with a corresponding
  application query update or backed by another index.

Each result therefore records `maxEvidenceLevel: static_tool` and validator
version `1.0.0`. This module is internal to `@ctr/evidence`; it does not modify
package exports, sandbox execution or publication behavior.
