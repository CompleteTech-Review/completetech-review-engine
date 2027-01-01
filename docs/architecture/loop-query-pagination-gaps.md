# Loop query pagination gaps

`compareLoopQueryPaginationGaps` compares caller-normalized repeated offset
pagination schedules across two revisions to spot newly introduced gaps between
consecutive requested windows inside bounded loops. It is an internal,
deterministic helper in `@ctr/evidence` and is not exported from the package
entry point.

## Input model

The comparator reuses the normalized snapshot, site, and pagination types from
`loop-query-offset-work`. Each snapshot declares whether control flow and site
inventory are complete and lists at most 10,000 query sites. Duplicate
`(functionIdentity, siteIdentity)` pairs and contradictory `functionName`
values for the same `functionIdentity` within a snapshot are rejected.

## Analytical computation

For matched repeated sites with finite enclosing loop bounds, exactly one call
per iteration, and `offset` pagination on both revisions:

- The iteration count `N` is the exact `BigInt` product of `loopBounds` (`0n` if
  any bound is zero).
- Iteration `i` (`0 <= i < N`) requests `[startOffset + i * offsetStep,
startOffset + i * offsetStep + pageSize)`.
- For `N <= 1` or `offsetStep <= pageSize` (exact adjacency, overlap, or
  constant offset), there are no gaps between consecutive requested windows.
- For `N >= 2` and `offsetStep > pageSize`, every consecutive pair leaves a gap
  of width `offsetStep - pageSize`:

```text
gapCount = N - 1
firstSkippedInterval = [startOffset + pageSize, startOffset + offsetStep)
totalSkippedPositions = (N - 1) * (offsetStep - pageSize)
```

Positions before the initial request (`< startOffset`) and after the final
window (`>= startOffset + (N - 1) * offsetStep + pageSize`) are excluded.
Intermediate and final counts use checked `BigInt` arithmetic and are emitted
as exact decimal strings so schedules exceeding `Number.MAX_SAFE_INTEGER` do
not lose precision.

## Diagnostics and limitations

- `pagination-gap-introduced`: emitted when the `before` schedule has no gap
  between consecutive windows and the `after` schedule introduces one.
  Pre-existing gaps are not re-reported as newly introduced.
- `missing-bounds`: emitted when either revision has a `null` loop bound or
  `callsPerIteration: 'unknown'`.
- `incomparable-strategy`: emitted when either revision uses `cursor` or
  `unknown` pagination.
- `inconclusive`: emitted when either snapshot has `complete: false`.

Whenever any matched repeated site produces `missing-bounds` or
`incomparable-strategy`, the overall `status` is `inconclusive` while
preserving per-site diagnostics in deterministic sorted key order.

All outputs are labeled `evidenceLevel: 'model_inferred'` and
`patternBasis: 'inferred_request_pattern'`. They describe skipped offset
positions in caller-supplied request schedules, not database access or actual
missing rows.
