# dbt incremental sync column loss corpus v1

Only **r1 → r2** introduces loss in the three-revision history. Comparing the
endpoints alone would miss it. The [fixture](../../fixtures/evaluation/incremental-sync-column-loss-corpus-v1/corpus.json)
stores synthetic manifest revisions, destination inventories and hand-written
expectations for each comparison.

| Revision | Mode for `model.retail.orders` | Projected columns | Finding from the previous revision |
| -------- | ------------------------------ | ----------------- | ---------------------------------- |
| r1       | `append_new_columns`           | `id`, `email`     | Starting revision                  |
| r2       | `sync_all_columns`             | `id`              | Loss of destination column `Email` |
| r3       | `sync_all_columns`             | `id`, `email`     | None after restoration             |

The inventory stays fixed across these comparisons to isolate projection changes.
The retail destination lists `id`, `Email` and `legacy_code`. The helper matches
names case-insensitively and reports the destination spelling. No revision
projects `legacy_code`. The second model, `model.wholesale.orders`, keeps both
`id` and `email` throughout.

The second regression starts in sync mode and removes the same column
(`sync-base → r2`). Five controls are clean. They cover restoration, the net
change from r1 to r3, removing `email` while staying in append mode, switching
to sync when neither projection includes `email`, and replaying r1 → r2 when
only the wholesale destination has that column.

## Local replay

From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/incremental-sync-column-loss-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Vitest calls [`compareDbtIncrementalSchemaSync`](../architecture/dbt-incremental-schema-sync.md)
and checks the full result against each stored label, including inventory
completeness and uncomparable model IDs and reasons. Findings match one to one
within a comparison by model ID, column name, both schema change modes and
`model_inferred` evidence level. A duplicate consumes no additional label.
Substituting the wholesale model or the already-synchronized label for the first
regression gives **one miss and one extra** in each trial.

Seven scored comparisons yield **2 true positives, 0 extras and 0 misses**.
Local finding precision is 2/(2 + 0 extras) = 1.00 and recall is
2/(2 + 0 misses) = 1.00. Clean comparisons can contribute extras.

Two uncertain comparisons are checked separately and excluded in full from both
denominators. A partial inventory yields a retail finding and
`destination-inventory-unavailable` for wholesale. A complete inventory listing
both `Email` and `email` yields `ambiguous-column-identity` for retail.

These results measure the offline helper on supplied metadata. They establish
neither physical column loss nor the quality of the DataSteward agent. The
replay runs without dbt, SQL, warehouse access or live services. External
evaluations, quality floors and regression gates remain unchanged.
