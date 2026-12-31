# Generated column source lineage corpus v1

The [fictional revisions](../../fixtures/evaluation/generated-column-source-lineage-corpus-v1/corpus.json)
replay `analyzeMigrationGeneratedSourceLoss` on explicit column and dependency
inventories. The helper reads no SQL and runs no migrations.

When `shop.parts` moves to `plant.items`, `cost` becomes `unit_cost` and
`retail_price` and `bulk_price` become `list_price` and `trade_price`.
Dropping `plant.items.surcharge` breaks both expressions even though
`archive.items.surcharge` survives. Switching only `list_price` to the surviving
`allowance` leaves one finding for `trade_price`. Switching both is clean.
A coordinated rename of `surcharge` to `fee` is also clean. A separate loss on
`stock.bins` checks a dependent whose identity stays unchanged.

The replay matches each diagnostic once within its revision by code, original
generated column, optional `renamedTo`, missing source and sorted migration
coordinates. All columns are schema-qualified. Across three positive and two
clean revisions, **4 true positives, 0 false positives and 0 false negatives**
give **precision 4/4 = 1.00** and **recall 4/4 = 1.00**. Changing one expected
`renamedTo` in the two-finding case gives one match, one extra and one miss.

Three unscored inputs must throw. Two tables or two generated columns claim
the same rename target, or the final dependency inventory is incomplete.
These local measurements leave the external corpus, DataGuard quality floor
and release gates unchanged. The owner decides the floor and gate policy.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/generated-column-source-lineage-corpus.test.ts --maxWorkers=1 --reporter=verbose
```
