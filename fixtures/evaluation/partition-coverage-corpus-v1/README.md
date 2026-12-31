# Partition coverage corpus v1

This folder holds a fictional, offline corpus for DataGuard's
`compareMigrationPartitionGaps` helper in `@ctr/evidence`.

- `corpus.json` contains only the versioned input snapshots (`before`, `after`, and
  caller-supplied `sources`). It does not contain expected labels or computed results.
- `labels.json` stores the expected labels (`scorable`, `expectedGaps`,
  `expectedInconclusive`, and `expectedSources`) separately from the inputs and
  computed output.

## Cases

Nine scorable cases (seven positive lost-range diagnostics across four defect cases, plus
five clean negative cases):

- `split-interior-gap`: interior range `[140, 150)` lost during a multi-partition split.
- `lost-boundary-value`: single boundary value `[100, 101)` dropped between adjacent partitions.
- `multiple-disjoint-losses`: disjoint losses across four partitions (`[50, 60)`,
  `[199, 200)`, `[200, 201)`, and `[350, 400)`). Because `compareMigrationPartitionGaps`
  reports gaps per prior partition, the cross-boundary loss of `{199, 200}` produces
  two adjacent diagnostics (`[199, 200)` and `[200, 201)`).
- `preexisting-gap-excluded`: preexisting gap `[100, 120)` stays outside the score;
  only the formerly covered range `[50, 60)` is labeled.
- `adjacent-replacement-clean`: adjacent renamed partitions with unchanged coverage.
- `rebalanced-split-clean`: three-way split rebalanced into four touching partitions
  with unchanged coverage.
- `corrected-revision-clean`: corrected migration revision that fills a draft gap.
- `independent-clean-default-fallback`: explicit ranges replaced by a default partition.
- `independent-clean-multi-table-rename`: same-named tables in separate schemas merged
  with full coverage retained.

Four unscored (inconclusive) cases checked separately so unavailable comparisons
cannot inflate recall or precision:

- `incomplete-before-inventory`: `before.complete` is `false` with a visible candidate loss.
- `incomplete-after-inventory`: `after.complete` is `false` with a visible candidate loss.
- `changed-partition-key-inconclusive`: partition key changes from `created_day` to `event_day`.
- `dropped-default-partition-inconclusive`: prior default partition is removed, leaving
  coverage outside explicit ranges unknown.

## Replay

Run the corpus replay test from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/partition-coverage-corpus.test.ts --maxWorkers=1
```

The test invokes `compareMigrationPartitionGaps` on every entry in `corpus.json`,
rejects missing, extra, or repeated case IDs across inputs, labels, and observations,
matches exact `(schema, table, partitionKey, lowerInclusive, upperExclusive)` tuples
once each, checks source attribution independently against `labels.json`, and verifies
that the scorer detects a wrong label.

## Recorded local result

On the nine scorable cases, the local replay records **precision 1.00** and
**recall 1.00** (seven true positives, zero false positives, zero false negatives).
The four unavailable/inconclusive cases are reported separately in `unscoredCases`
and excluded from the precision and recall denominators.

## Limitations

These local results measure only this small authored fixture against the
deterministic offline comparison helper. They do not parse or execute SQL, inspect
live database data, or prove tool execution beyond caller-supplied provenance.
These local results cannot establish an approved evaluation floor or change the
external evaluation gate; choosing a floor and regression policy remains an owner
decision.
