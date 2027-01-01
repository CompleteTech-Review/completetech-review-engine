# dbt combination test fit corpus v1

The [seven synthetic cases](../../fixtures/evaluation/dbt-combination-test-fit-corpus-v1/corpus.json)
replay `compareDbtIncrementalKeyTestFit` version `1.0.0` against normalized incremental
models and complete test inventories. Each case has independent, literal labels for
`key-test-coverage-lost`. An empty label list means the case should produce no finding.

## What changes

- `stale-combination` adds `line_id` to the key on `tenant_id` and `order_id`.
  The same enabled test still covers only the original pair. In `updated-replacement`,
  a new test covers all three columns in a different order and preserves coverage.
- `order-only` and `repeated-components` keep the same key membership. Both are clean.
- `two-partial-combinations` tests the tenant and order pair, then the order and
  line pair. Together they mention every column, but neither tests the full key.
- In `only-one-model-covered`, both models add `line_id`. The replacement on
  `model.shop.orders` leaves `model.archive.orders` uncovered. Only
  `test.archive.order_pair` and `test.archive.orders_key` supported its previous
  key. The filtered `test.archive.recent_orders` did not qualify.
- In `both-models-uncovered`, both models replace `order_id` with `invoice_id`
  and keep stale tests. Each model has its own finding for the same column sets.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-combination-test-fit-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay matches each finding to at most one unused label in its case. It checks
the full model ID, sorted distinct base and head columns, exact supporting base
test IDs, empty head test IDs, finding code and `model_inferred` evidence level.
All seven cases had empty diagnostics. Precision divides matches by observed
findings. Recall divides matches by expected findings.

| Replay                                           | Matches | Extras | Misses | Precision | Recall |
| ------------------------------------------------ | ------: | -----: | -----: | --------: | -----: |
| Seven cases                                      |       5 |      0 |      0 |       5/5 |    5/5 |
| One wrong label in the two-finding case          |       1 |      1 |      1 |       1/2 |    1/2 |
| One additional duplicate in the two-finding case |       2 |      1 |      0 |       2/3 |    2/2 |

The replay deliberately changes the shop model ID, head membership and supporting
test ID one at a time. Each change yields the same one-miss result. These checks
and the duplicate observation are separate from the seven-case totals.

The helper compares metadata only. The replay runs no dbt tests or warehouse
queries and cannot establish uniqueness in data. These local measurements leave
the external evaluation corpus, DataSteward quality floor and regression gate open.
