# SpecTrace example requirement exchanges v1

A requirement can keep the same number of usable examples while losing the
row that demonstrates a particular rule. This [synthetic corpus](../../fixtures/evaluation/example-requirement-exchanges-corpus-v1/corpus.json)
tests [analyzeGherkinRowLinkRetargeting](../architecture/gherkin-row-link-retargeting.md)
on seven pairs of normalized revisions. Each case supplies explicit row
correspondences and independent, hand-authored evidence labels.

## Replay locally

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/example-requirement-exchanges-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## What changes

In `balanced-exchange`, the express and standard blocks move from
`features/shipping.feature` to `features/orders/delivery.feature`. Both
requirements stay `referenced` with two usable rows each.

| Requirement                        | Retained row    | Lost row        | Gained row      |
| ---------------------------------- | --------------- | --------------- | --------------- |
| `parcel/dispatch/REQ-1` (express)  | central 12 → 42 | islands 13 → 33 | hills 23 → 43   |
| `parcel/dispatch/REQ-2` (standard) | coast 22 → 32   | hills 23 → 43   | islands 13 → 33 |

The `block-move` control reverses the block order and renames the blocks in
the new file. Islands follows express to line 43 and hills follows standard
to line 33. All four rows retain their targets.

In `identical-exchange` and `identical-move`, both pickup rows have the same
title and cells. The destinations even share the same line numbers in two
different files. Only the supplied pairings differ. Pairing line 12 with the
locker and line 22 with the store exchanges the two targets, each still
demonstrated by one row. Reversing those pairings retains both targets. The
store reference changes origin from `both` to `outline` without losing membership.

Three inconclusive cases have exact assertions and contribute to neither
precision nor recall.

- `no-pairings` supplies no correspondences. There are no comparisons or changes.
- `unmatched-row` points to absent locker line 17. The helper reports the
  unusable destination and leaves line 16 alone.
- `inventory-unavailable` repeats the pickup exchange with empty, incomplete
  inventories. The structural losses and gains remain visible. Target resolution
  and requirement coverage are `unknown` on both sides.

## Local results

Vitest checks each comparison, the global lists, coverage and the complete
lost and gained examples under each requirement. Each match consumes one
label in the same case and group. Equality includes the target kind and ID,
both paths, outline, block and row lines, names, origins, statuses, usable
row evidence and `model_inferred` evidence level.

Across the two regressions and two clean controls, precision is hits divided
by observed records and recall is hits divided by expected records. Each
group is measured separately because the summaries contain the row changes.

| Group                        | Hits | Extras | Misses | Precision | Recall |
| ---------------------------- | ---: | -----: | -----: | --------: | -----: |
| Removed targets              |    4 |      0 |      0 |      1.00 |   1.00 |
| Added targets                |    4 |      0 |      0 |      1.00 |   1.00 |
| Retained targets             |    8 |      0 |      0 |      1.00 |   1.00 |
| Requirements losing examples |    4 |      0 |      0 |      1.00 |   1.00 |

As a scoring check, replacing destination line 33 with neighboring line 32
in one removal label leaves one hit, one miss and one extra across the two
removals in `balanced-exchange` (precision and recall 0.50). Duplicating an
observation also produces an extra.

These scores describe offline trace evidence only. They establish neither
scenario execution nor requirement satisfaction. The replay uses no live
services, parser or model. It leaves the external evaluation corpus, agent
quality floor and regression gate unchanged.
