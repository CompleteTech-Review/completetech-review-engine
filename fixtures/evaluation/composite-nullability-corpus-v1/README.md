# Composite nullability corpus v1

Versioned synthetic evaluation fixtures for replaying effective nullability changes on retained composite `MATCH FULL` foreign keys through `compareMigrationCompositeNullability`. No SQL is executed.

## Fixture layout

- `corpus.json`: version `1` dataset containing independently authored `before` and `after` foreign key inventories, caller-supplied `sources`, and independent `expected` labels.

## Label schema

Each case carries an `expected` object with an `outcome` field:

- `outcome: "determinate"`
  - `conclusive`: `true`.
  - `provenance`: exact expected provenance object (`validatorVersion: "1.0.0"`, `maxEvidenceLevel: "static_tool"`).
  - `diagnostics`: exact ordered list of expected composite `MATCH FULL` nullability-tightening diagnostics. An empty array (`[]`) means a clean comparison with no partially tightened composite `MATCH FULL` key.
  - Each diagnostic specifies:
    - `code`: `"composite-match-full-nullability-tightened"`.
    - `table`: case-sensitive `{ schema, table }`.
    - `constraint`: case-sensitive constraint name.
    - `match`: `"FULL"`.
    - `columns`: ordered list of member column names.
    - `tightenedColumns`: exact columns tightened from `nullable` to `nonnullable`.
    - `affectedNullableColumns`: exact columns remaining `nullable`.
    - `sources`: expected source references sorted by `path` ascending, then `line` ascending.
- `outcome: "unknown"`
  - `reason`: classification explaining why the comparison is inconclusive (`"unknown column nullability"` or `"incomplete inventory"`).
  - `conclusive`: `false`.
  - `provenance`: exact expected provenance object (`validatorVersion: "1.0.0"`, `maxEvidenceLevel: "static_tool"`).
  - `diagnostics`: exact expected diagnostic array (`[]`).
  - Unknown cases are scored separately from determinate cases and are never treated as a clean comparison.

## Cases

| Case ID | Outcome | Purpose |
| --- | --- | --- |
| `overlapping-match-full-shared-column-tightened` | `determinate` | One migration tightens shared `tenant_id` across two overlapping `MATCH FULL` keys (`orders_account_fk`, `orders_customer_fk`) with unsorted sources |
| `overlapping-match-full-both-keys-completed` | `determinate` | Paired clean migration completing both overlapping `MATCH FULL` keys |
| `match-simple-sibling-with-match-full` | `determinate` | `MATCH SIMPLE` sibling shares `tenant_id` with a `MATCH FULL` key; only the `MATCH FULL` constraint is reported |
| `previously-mixed-key-with-all-nullable-sibling` | `determinate` | Previously mixed `MATCH FULL` key alongside an all-nullable `MATCH FULL` sibling; only the all-nullable transition is reported |
| `namesake-constraint-across-schemas` | `determinate` | Identical table and constraint names under `alpha` and `beta`; only `alpha.orders` is reported |
| `unknown-column-nullability-state` | `unknown` | Unknown column nullability state in `after` snapshot produces an inconclusive result |
| `incomplete-after-inventory` | `unknown` | Incomplete `after` snapshot distinguished from a clean comparison |

## Scoring

The test replays every case through `compareMigrationCompositeNullability`, checks exact `conclusive`, provenance, sorted source references, and diagnostic attribution on determinate cases, computes precision and recall over exact diagnostic tuples on determinate cases, accounts for unknown cases separately, and verifies that missed positives, spurious results, and cross-constraint leakage fail scoring.

## Local Vitest command

From the repository root (with one worker):

```bash
pnpm --filter @ctr/evidence exec vitest run test/composite-nullability-corpus.test.ts --maxWorkers 1
```
