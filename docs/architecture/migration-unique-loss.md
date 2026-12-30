# Migration unique constraint loss detection

`compareMigrationUniqueLoss` complements `compareMigrationUniqueConstraints` by
detecting weakened declared uniqueness guarantees on retained tables. It is an
internal offline helper in `@ctr/evidence` and does not modify the additions
analyzer or package exports.

## Supported subset

- Compares caller-normalized ordinary unique constraints as sorted sets of column
  identities on tables present in both `before` and `after` inventories.
- Treats constraint renames and column reordering as equivalent.
- Treats a surviving ordinary unique constraint whose columns are a subset of a
  previous key (`after ⊆ before`, including narrowing) as still protecting that
  previous combination.
- Treats a strictly wider key (`after ⊃ before`) or disjoint/overlapping key as
  not protecting the previous combination, emitting `unique-constraint-weakened`.
- Qualifies table identity by schema so identically named tables in separate
  schemas are compared independently.
- Ignores removed tables.
- Deduplicates identical logical keys per table so repeated definitions with
  different names emit at most one `unique-constraint-weakened` diagnostic.
- Preserves canonically sorted source coordinates on every diagnostic.

## Conservative behavior and bounds

- Both inventories must be marked complete; otherwise the helper emits
  `unique-constraint-inventory-incomplete` and suppresses confirmed weakening
  diagnostics.
- Partial indexes (`partial: true`), expression keys (`expressions` non-empty),
  repeated columns, and unresolved identities emit `unique-constraint-unsupported`.
  An unresolved identity suppresses confirmed weakening globally; the other
  unsupported kinds suppress confirmed weakening for the identified table.
- Input inventories are capped at 10,000 tables and 10,000 constraints per side.
- Exact key matches use a set lookup. Non-exact subset checks are capped at
  50,000 comparisons per table; exceeding that bound emits
  `unique-constraint-comparison-limit-exceeded` instead of partial weakening
  diagnostics for that table.

## Limitations

- The helper performs no SQL parsing, execution, I/O, or row inspection, and does
  not infer whether duplicate rows exist in data or whether a migration succeeds.
- Ordinary SQL `NULL` semantics (and `NULLS NOT DISTINCT` differences) are not
  modeled.
- Provenance sets `maxEvidenceLevel` to `static_tool`; it does not prove a tool
  ran or establish trusted source attribution.
- Not integrated with sandbox activation, manifests, or UI.
