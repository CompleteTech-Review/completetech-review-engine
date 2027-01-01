# Loop query window overlap

`compareLoopQueryWindowOverlap` is an internal PerfLens helper in `@ctr/evidence`.
It compares complete `before` and `after` snapshots of loop pagination requests.
For example, two requests with limit 10 at offsets 0 and 10 cover 20 distinct
positions. Moving the second offset to 5 leaves the request count and limits
unchanged, but covers only 15 distinct positions. The helper reports an increase
from zero to five repeated positions.

## Caller contract

- Set `complete` only when the inventory includes every site and every request,
  including duplicates and empty pages. An incomplete snapshot makes the whole
  comparison inconclusive.
- Identify each site by `functionIdentity` and `siteIdentity`. The display
  `functionName`, relative `file` and positive `line` may change across revisions.
  Only sites present in both snapshots are compared.
- Within a site, supply one group per `partitionIdentity` and
  `orderedResultIdentity` pair. Reusing an ordered result identity certifies
  identical membership and order within that partition, across all requests and
  both revisions. Account for filters, ties and intervening writes. Use `null`
  if this cannot be established. Matching query text alone is insufficient.
- Include the exact `cardinality` when known. With `null` on both sides the
  helper counts logical positions as requested, which may extend past the actual
  result. Supply each request in `windows` as an explicit `{ offset, limit }`.

An unconfirmed order, a changed group set or a changed cardinality (including
a change in availability) makes that site and the overall status inconclusive.
Other comparable sites retain their diagnostics. Use an empty window list for
a known group with zero requests.

## Counting and limits

Each window covers `[offset, offset + limit)`, intersected with
`[0, cardinality)` when known. Empty intersections count as requests with zero
positions. Within each group, the helper sorts nonempty intervals by start
and counts only the portion of each interval beyond the furthest covered end.
Adjacent pages share no positions. A position requested three times contributes
two repeats. For a group of `n` windows this takes O(n log n) time and O(n)
space, independent of row count.

The helper sums requested lengths and union lengths separately across groups.
Their difference is the site's repeated position count. Only a strict increase
produces `window-overlap-increased`, with both locations and totals. Diagnostics
are sorted by the serialized function and site identity pair.

Each snapshot allows up to 10,000 sites, 10,000 groups and 100,000 windows in
total. Names and identities are limited to 512 characters and paths to 1,024.
Malformed data, duplicate site or group keys, and inconsistent names for one
function in a snapshot are rejected. Counts, offsets, limits, endpoints before
clipping and position totals must be nonnegative safe integers.

Evidence stays at `model_inferred`. The caller establishes completeness and
identity. This helper does no SQL analysis, sandbox execution or live testing.
It makes no estimate of database scans, wall time or cache hits.
