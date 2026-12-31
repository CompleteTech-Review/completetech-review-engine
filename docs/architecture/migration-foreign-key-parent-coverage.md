# Migration foreign key parent coverage

`compareMigrationForeignKeyParentCoverage` detects retained foreign keys that
lose their last eligible unique target on the referenced parent table during a
migration. It operates strictly offline on caller-normalized foreign key and
candidate parent unique key inventories and reports structural mismatches with
migration source attribution.

This helper evaluates **parent unique-target eligibility** only. It is
distinct from child lookup index coverage: an index on the child table's
referencing columns never satisfies parent uniqueness for a foreign key.

## Matching rules

A foreign key is treated as retained when the exact case-sensitive identity
`(schema, table, name)` appears in both `before.foreignKeys` and
`after.foreignKeys` with the exact same `parent` `(schema, table)` and ordered
`columnPairs` (`child`, `parent`). Removed or rebound foreign keys are not
reported.

A candidate parent key is eligible to satisfy a retained foreign key only when
all of the following hold:

1. Its `(schema, table)` exactly matches the foreign key's `parent` table.
2. Its `keyColumns` set matches the foreign key's referenced `parent` column set
   regardless of column order. Non-key `includedColumns` are ignored when
   matching, while extra or missing key columns disqualify the candidate.
3. `valid === 'valid'` (invalid keys are ineligible).
4. `uniqueness === 'immediate'` (deferrable uniqueness is ineligible).
5. `partial === false` (partial unique indexes are ineligible).
6. `expression === false` (expression-based keys are ineligible).

When a retained foreign key had at least one eligible parent key in `before`:

- If at least one eligible parent key remains in `after` (including an
  equivalent replacement or a composite key in a different order), no diagnostic
  is emitted.
- If no eligible key remains in `after` and at least one matching candidate key
  has `unknown` validity, uniqueness, partial, or expression status,
  `foreign-key-parent-coverage-unknown` is emitted and `conclusive` is `false`.
- Otherwise, `foreign-key-parent-coverage-lost` is emitted with the retained
  foreign key definition, bounded summaries of `beforeEligibleKeys` and
  `afterIneligibleKeys` (with their disqualifying reasons), a structural
  explanation, and sorted migration `sources`.

## Completeness, validation, and bounds

If either `before.complete` or `after.complete` is `false`, comparison is
skipped and `foreign-key-parent-inventory-incomplete` is returned with
`conclusive: false` so missing inventory entries are never misreported as
coverage loss.

Malformed, sparse, duplicate, or oversized inputs throw:

- At most 10,000 entries in each `foreignKeys` and `parentKeys` array.
- At most 128 column pairs or key/included columns per constraint or key.
- Identifiers must be non-blank strings of at most 256 characters with no ASCII
  control characters.
- Duplicate `(schema, table, name)` identities within a side throw.
- Duplicate column names within `child`, `parent`, `keyColumns`, or
  `includedColumns` throw.
- 1 to 100 unique `{ path, line }` source references with normalized relative
  paths up to 512 characters and positive safe-integer line numbers.

Output is deterministic, sorted, and bounded to at most 1,000 diagnostics
(`truncated` and `totalDiagnostics` record any truncation) with at most 10
key summaries per diagnostic. Inputs are never mutated.

## Scope and limits

Provenance reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`. This module is internal to `@ctr/evidence`
with no changes to package exports, runtime wiring, manifests, or UI. No SQL is
executed, no live database is queried, and no data violation is predicted.
Callers remain responsible for normalizing identifiers, resolving inventory
completeness, and verifying migration source relevance.
