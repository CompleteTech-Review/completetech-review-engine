# Foreign key action corpus v1

Versioned synthetic evaluation fixtures for replaying silent referential action changes on retained foreign key constraints through `compareMigrationForeignKeyActions`. No SQL is executed.

## Fixture layout

- `corpus.json`: version `1` dataset containing independently authored `before` and `after` foreign key inventories, caller-supplied `sources`, and independent `expected` labels.

## Label schema

Each case carries an `expected` object with an `outcome` field:

- `outcome: "determinate"`
  - `provenance`: exact expected provenance object (`validatorVersion: "1.0.0"`, `maxEvidenceLevel: "static_tool"`).
  - `diagnostics`: exact ordered list of expected referential action changes. An empty array (`[]`) means a clean comparison with no silent action change.
  - Each diagnostic specifies:
    - `code`: `"changed-on-delete-action"` or `"changed-on-update-action"`.
    - `foreignKey`: full case-sensitive identity (`schema`, `table`, `constraint`, ordered `columns`, `referencedSchema`, `referencedTable`, ordered `referencedColumns`).
    - `before` and `after`: explicit SQL referential actions (`NO ACTION`, `RESTRICT`, `CASCADE`, `SET NULL`, or `SET DEFAULT`).
    - `sources`: expected source references sorted by `path` ascending, then `line` ascending.
- `outcome: "unknown"`
  - `reason`: exact error message expected to be thrown by the comparator (`"conflicting identity"` for swapped composite key order, or `"incomplete inventory"` for incomplete snapshots).
  - Unknown cases are scored separately from determinate cases and are never treated as a clean comparison.

## Cases

| Case ID | Outcome | Purpose |
| --- | --- | --- |
| `on-delete-only-change` | `determinate` | Independent `ON DELETE` change (`RESTRICT` → `CASCADE`) with unsorted sources |
| `on-update-only-change` | `determinate` | Independent `ON UPDATE` change (`RESTRICT` → `SET DEFAULT`) on a composite key |
| `simultaneous-on-delete-and-on-update` | `determinate` | Simultaneous `ON DELETE` and `ON UPDATE` changes with unsorted sources |
| `shared-constraint-name-across-schemas` | `determinate` | Schema-qualified tables sharing table and constraint names |
| `unchanged-constraint-moved-line` | `determinate` | Clean negative: unchanged constraint moved to another source line |
| `swapped-composite-key-order` | `unknown` | Composite key column order swapped under the same constraint name |
| `incomplete-before-inventory` | `unknown` | Incomplete `before` snapshot distinguished from a clean comparison |
| `incomplete-after-inventory` | `unknown` | Incomplete `after` snapshot distinguished from a clean comparison |

## Scoring

The test replays every case through `compareMigrationForeignKeyActions`, checks exact provenance and diagnostic attribution on determinate cases, computes precision and recall over exact diagnostic tuples on determinate cases, reports unknown cases separately, and verifies that both a missed positive and a spurious result fail the scorer.

## Local Vitest command

From the repository root (with one worker):

```bash
pnpm --filter @ctr/evidence exec vitest run test/foreign-key-action-corpus.test.ts --maxWorkers 1
```
