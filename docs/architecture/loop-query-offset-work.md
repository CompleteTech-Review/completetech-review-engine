# Loop query offset work

`compareLoopQueryOffsetWork` compares caller-normalized repeated offset
pagination schedules for the same query site across two revisions. It is an
internal, deterministic helper in `@ctr/evidence` and is not exported from the
package entry point.

## Supported input

Each snapshot declares whether control flow and site inventory are complete and
lists at most 10,000 query sites. Each site provides stable `functionIdentity`
and `siteIdentity` values, a `functionName`, a relative `file` path, a
positive `line` number, `multiplicity` (`unknown`, `single`, or `repeated`),
enclosing `loopBounds` (up to depth 256, nonnegative safe integers or `null`),
`callsPerIteration` (`1` or `unknown`), and a normalized `pagination` strategy:

- `offset`: fixed positive `pageSize`, nonnegative `startOffset`, and
  nonnegative `offsetStep`, representing `offset(i) = startOffset + i * offsetStep`
  for `0 <= i < N`.
- `cursor`: cursor-based pagination (no offset fields allowed).
- `unknown`: unresolved pagination strategy (no offset fields allowed).

Duplicate `(functionIdentity, siteIdentity)` pairs and contradictory
`functionName` values for the same `functionIdentity` within a snapshot are
rejected. Keys are length-prefixed so boundary shifts cannot collide.

## Computation and diagnostics

For matched repeated sites with finite loop bounds and exactly one call per
iteration, the total iteration count `N` is the exact `BigInt` product of the
enclosing loop bounds (zero if any bound is zero). Cumulative requested skips
are computed in O(1) using the arithmetic series formula without iterating over
pages:

```text
requestedRows = N * pageSize
cumulativeRequestedSkips = N * startOffset + offsetStep * N * (N - 1) / 2
```

All counts are emitted as exact decimal strings so products exceeding
`Number.MAX_SAFE_INTEGER` do not lose precision.

The comparator distinguishes:

- `offset-work-increased`: both revisions use `offset`, total requested rows are
  unchanged, and cumulative requested skips increased. Equal totals with
  different slopes, constant unchanged offsets, and zero-iteration loops do not
  report growth.
- `missing-bounds`: both revisions use `offset`, but either a loop bound is
  `null` or `callsPerIteration` is `unknown`.
- `incomparable-strategy`: either revision uses a non-offset strategy (for
  example, conversion to `cursor` pagination), or total requested rows changed
  between revisions.
- `inconclusive`: either snapshot has `complete: false`.

Whenever any matched repeated site produces `missing-bounds` or
`incomparable-strategy`, the overall result `status` is `inconclusive` while
preserving per-site diagnostics in deterministic sorted key order.

## Limitations

Results are labeled `evidenceLevel: 'model_inferred'` and
`patternBasis: 'inferred_request_pattern'`. They describe requested skip counts
from caller-supplied models, not database execution time, index usage, buffer
hits, or observed runtime behavior. The helper does not parse or execute SQL,
inspect control flow, contact external services, or make blocking decisions.
