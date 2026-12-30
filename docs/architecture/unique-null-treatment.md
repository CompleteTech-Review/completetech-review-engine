# Unique key NULLS DISTINCT treatment comparison

`compareUniqueNullTreatment` compares caller-normalized inventories of declared
ordinary unique constraints and explicit column nullability on retained tables.
It detects when an unchanged logical unique key changes its explicit
`NULLS DISTINCT` treatment on a key that contains at least one nullable column.
It is an internal offline helper in `@ctr/evidence` and does not modify package
exports, manifests, or runtime activation.

## Supported input

- Tables are qualified by `(schema, table)` and capped at 10,000 entries per side.
- Column nullability declarations supply `{ schema, table, column, nullable? }`
  and are capped at 10,000 entries per side.
- Unique constraint declarations supply `{ schema, table, name, columns, nullsTreatment?, partial?, expressions? }`
  and are capped at 10,000 entries per side. Each key allows at most 64 columns.
- `nullsTreatment` must be explicitly `'nulls-distinct'` or `'nulls-not-distinct'`
  when present; missing values are treated as uncertain rather than defaulting to
  a database dialect assumption.
- Keys are matched across `before` and `after` by `(schema, table, sorted(columns))`,
  independently of constraint name or column order.
- Source coordinates are validated, deduplicated, canonically sorted, and
  preserved on every diagnostic.

## Classification and uncertainty

- `nulls-distinct` to `nulls-not-distinct` on a key with at least one nullable
  member emits `unique-null-treatment-tightened`.
- `nulls-not-distinct` to `nulls-distinct` on a key with at least one nullable
  member emits `unique-null-treatment-relaxed`.
- Keys whose columns are all explicitly non-nullable (`nullable: false`) produce
  no treatment-change diagnostic.
- Unrelated changed keys whose column membership differs are ignored.
- Missing or conflicting `nullsTreatment` declarations on either side emit
  `unique-null-treatment-uncertain` with `missing-nulls-treatment` or
  `conflicting-nulls-treatment`.
- Missing or conflicting column nullability declarations emit
  `unique-null-treatment-uncertain` with `missing-nullability` or
  `conflicting-nullability`.
- Nullability changes alongside a treatment change emit
  `unique-null-treatment-uncertain` with `nullability-changed`.
- Incomplete inventories emit `unique-null-treatment-inventory-incomplete` and
  suppress confirmed findings.
- Partial indexes, expression keys, duplicate columns, and unresolved constraint
  identities emit `unique-null-treatment-unsupported`. An unresolved identity
  suppresses confirmed findings globally; the other unsupported kinds suppress
  confirmed findings for the identified table.
- Diagnostics are emitted in deterministic order: incomplete inventory,
  unsupported, uncertain, tightened, then relaxed.

## Evidence limits

- The helper performs no SQL parsing, execution, I/O, or row inspection, and
  does not predict existing data violations or migration success.
- Provenance sets `maxEvidenceLevel` to `static_tool`; it does not prove a tool
  ran or establish trusted source attribution.
- Not integrated with sandbox activation, manifests, or UI.
