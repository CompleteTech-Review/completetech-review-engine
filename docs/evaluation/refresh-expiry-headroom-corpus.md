# ScaleArchitect cache refresh headroom corpus v1

Run the focused offline replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/refresh-expiry-headroom-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The [versioned fixture](../../fixtures/evaluation/refresh-expiry-headroom-corpus-v1/corpus.json)
contains nine synthetic cases with 14 hand-labeled policies. At a fixed start of
59 minutes, three durations finish one millisecond before, exactly at, and one
millisecond after the hour. A second series holds duration at six seconds and
moves the start across the same three finish conditions for a one-minute expiry.
It also starts exactly at expiry and one millisecond later.

The test converts each mixed-unit input to integer milliseconds with `BigInt`
and checks the fixture's `milliseconds` triple (expiry, start, duration).
Subtracting start from expiry gives the time available. Only a duration shorter
than that time leaves positive headroom. Exact completion, overrun from an
earlier start and starting at expiry have distinct timeline labels but share
`refresh-reaches-boundary`. A strictly late start yields
`refresh-starts-after-expiry`. An unknown expiry, start or duration gives
`timing-unavailable` without a numeric estimate.

For each case, [`reviewCacheRefreshWindow`](../architecture/cache-refresh-window.md)
must return identical observations for the mixed-unit and millisecond inputs.
The replay counts each policy once. It matches complete observations by case,
environment, resource, code, timing fields, evidence level and source roles,
files and lines. Each match consumes one label. All 14 matched, including three
clean policies and three inconclusive policies with unknown timings.

## Local defect scores

Only the eight seeded defects contribute positive labels. A reported defect
without a matching label counts as a false positive (FP). An unmatched seed
counts as a miss. Precision is TP / (TP + FP) and recall is TP / (TP + misses),
where TP counts matched defects.

| Replay                         | TP  | FP  | Misses | Precision | Recall |
| ------------------------------ | --- | --- | ------ | --------- | ------ |
| Original                       | 8   | 0   | 0      | 1.00      | 1.00   |
| Swap production resource names | 6   | 2   | 2      | 0.75      | 0.75   |
| Duplicate one finding          | 8   | 1   | 0      | 8/9       | 1.00   |

The production `catalog` and `catalog-v2` findings share the same code.
Swapping just their resources preserves counts and breaks both matches.
The same resource names appear in staging and preview with clean or unknown
timings to check isolation across environments.

This small synthetic replay measures a static helper on normalized inputs.
It cannot establish live cache behavior, specialist model quality or an
external evaluation result. Runtime code, quality floors and release gates
remain unchanged.
