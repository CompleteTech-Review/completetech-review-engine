# ArchGuard direct import promotion corpus v1

The [hand-labeled corpus](../../fixtures/evaluation/direct-import-promotion-corpus-v1/corpus.json)
exercises [`compareImportEntrypointDistance`](../architecture/import-entrypoint-distance.md)
version 1.0.0 on synthetic import graphs. A promotion means an entrypoint
imports a target directly in head after reaching it only indirectly in base.
Every module in each complete snapshot is reachable from at least one declared
entrypoint. All three seeded cases retain the same modules across the edit.

## Coverage

In `shared-targets-by-entrypoint`, both entrypoints already reach both targets.
Each keeps its full set of reachable modules and adds one direct edge.

| New edge        | Shortest path in base             |
| --------------- | --------------------------------- |
| api → stock     | api → browse → catalog → stock    |
| worker → prices | worker → batch → catalog → prices |

The API has an equally short route through `search`. Code-unit ordering selects
`browse` even when `search` appears first. The replay reverses entrypoints,
module records and import lists in both snapshots and requires identical results.

In `cycle-entry-swap`, the CLI switches from `reader` to `index` and the cycle
keeps `reader` reachable. In `shortest-before-lexical-order`, the two-edge route
through `store` wins over the longer route through `audit`.

The four clean cases cover a new module, an unchanged direct import with an
alternate indirect route, a shorter path that remains indirect and a retained
target that only the other entrypoint could reach in base. Incomplete base and
head inventories each yield `incomplete-input`. A dangling head import yields
`unresolved-module`. These three inconclusive cases must return no transitions
and are excluded from clean counts and both metrics.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/direct-import-promotion-corpus.test.ts --maxWorkers=1
```

All 13 tests passed locally. The replay matches each observation once by case
ID, entrypoint, target, full prior witness and new edge. Precision divides
matches by observations. Recall divides matches by expected promotions.

| Seven complete cases       | True positives | False positives | False negatives | Precision | Recall |
| -------------------------- | -------------- | --------------- | --------------- | --------- | ------ |
| Hand labels                | 4              | 0               | 0               | 1.00      | 1.00   |
| Wrong witness via `search` | 3              | 1               | 1               | 0.75      | 0.75   |
| One duplicate observation  | 4              | 1               | 0               | 0.80      | 1.00   |

These results measure only the offline static comparison on this fixture.
They establish no ArchGuard quality floor or regression gate. Source extraction,
runtime behavior, external corpora and live model evaluation remain outside
this replay.
