# ScaleArchitect priority demand corpus v1

[`corpus.json`](../../fixtures/evaluation/priority-demand-corpus-v1/corpus.json)
contains six synthetic base and head pairs for
[`compareQueuePriorityStarvation`](../architecture/queue-priority-starvation.md).
Each scored queue keeps its capacity and total arrivals fixed. Changing which
class goes first can move the entire shortfall to other producers.

## Hand-calculated labels

All rates are jobs per second. Starting with the lowest priority number, give
each class up to its demand from the remaining capacity. Only a positive
increase in a class's shortfall earns a label. The fixture stores these labels
as literals independent of the comparator.

- **`priority-reorder`** — Capacity is 8 against demand of 13. Initially
  preview and thumbnail use 4 + 3, leaving 1 for export and a shortfall of 5.
  Serving export's 6 first leaves 2 for preview and 0 for thumbnail. Their
  respective shortfalls increase by 2 and 3.
- **`multiple-producers`** — Capacity is 10. Archive and rush initially use
  4 + 5, leaving standard short by 2. At head, rush (2 + 3) and standard (3)
  leave 2 for archive (3 + 1), now short by 2. Both rush sources carry the
  class total of 5. The three contributing locations and both archive locations
  come from the head revision.
- **`exact-capacity`** — Digest and receipt use exactly 5 + 4 = 9 in either
  order. Both are served, so the expected list is empty.
- **`partially-unmet-baseline`** — Live uses 4 of 7. Moving backfill's 2 ahead
  of scheduled leaves 1 instead of 3 for its demand of 5. Scheduled's shortfall
  rises from 2 to 4, so the label records only the increase of 2.
- **`shared-class-names`** — East and west each receive 6 express and 4 bulk.
  East moves bulk first, leaving 4 of 8 for express, a new shortfall of 2.
  West already serves bulk first and leaves 3 of 7 for express. Its unchanged
  shortfall of 3 contributes no finding.
- **`unknown-arrival-bounds`** — The index queue lacks a base bound and cache
  lacks a head bound. Both queue IDs must be inconclusive with no findings.
  This case is excluded from scoring.

## Offline replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/priority-demand-corpus.test.ts --maxWorkers=1
```

The suite pins the unique case IDs and matches whole findings one to one within
each case. It checks queue, affected class, demand, available capacity, incremental
shortfall, contributing classes and their demand, source files and lines for
contributors and affected producers, and `model_inferred` evidence. Reversing
queue, class and producer lists must preserve the result.

Across five scored cases the replay matched 5 findings with 0 extras and 0
misses. Precision was 5/(5 + 0) = 1 and recall was 5/(5 + 0) = 1. Separately,
both expected inconclusive queues were identified. Changing only one contributing
line in the single archive label gives 1 miss and 1 extra. A duplicate finding
also counts as an extra.

These results measure the offline comparator on this fixture only. They do not
establish live queue behavior or specialist model quality. Production code,
external datasets, CI gates and quality floors are unchanged.
