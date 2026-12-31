# ARIA feed position continuity

`evaluateAriaFeedPositionContinuity` compares two caller-normalized snapshots
of visible feed articles. A snapshot is complete when the caller has supplied
the entire visible window. Virtualization can leave gaps, and the total number
of articles can be unknown. If either window is incomplete, the helper validates
both inputs and counts retained identities but makes no pair comparisons.

## Matching and comparison

The caller supplies a stable, scope-qualified `feedId` for each feed, including
each nested feed, and a stable `articleId` within it. Matching uses both IDs.
Additions, removals and moves between feeds drop out of the comparison. A null
`feedId` means ambiguous membership. Each such observation contributes to
`unresolvedMemberships` and cannot establish a match.

For each retained pair in a feed, the helper compares the caller's explicit
`logicalOrder` ranks and the declared `position` values (`aria-posinset`) in
both windows. Array order and source lines have no bearing on logical order.

- A tie or a null value in either comparison makes that pair inconclusive.
  [Position collisions](aria-set-position-collisions.md) have a separate check.
- A change in relative logical order counts as a caller-declared reorder.
  Other pairs in the same feed remain eligible, including nonadjacent articles.
- For the remaining pairs, an inversion requires positions that agreed with
  logical order before and contradict it now. Persistent errors and repairs
  produce no diagnostic.

For example, suppose A still precedes B after a prepend. Positions 10 and 50
can become 11 and 51 or 11 and 78. Positions 60 and 20 introduce an inversion
even though each is unique and within a declared size of 100.

## Bounds and evidence

Each snapshot accepts up to 1,000 articles in a dense array. IDs use the
AccessFirst identifier syntax and are limited to 128 characters. Supplied ranks,
positions and source coordinates must be positive safe integers. A known
`setSize` must be a positive safe integer covering the declared position.
`-1` represents an unknown `aria-setsize`. Repository-relative paths are limited
to 512 characters. Malformed input or a duplicate identity in a resolved feed
rejects the whole call with `invalid normalized input`.

At most 499,500 pairs are examined. `inversionCount` includes every inversion.
The first 1,000 diagnostics retain both articles and their source ranges before
and after the change. They are ordered by feed ID, then by the earlier and later
articles in baseline logical order, with article ID breaking rank ties.

This internal offline rule emits Tier 0 `static_tool` evidence at most under
the [AccessFirst review contract](access-first-review.md). The caller must
verify provenance, ownership, visibility, order and source bindings for both
revisions. The helper runs no browser, checker or assistive technology. Its
results establish neither runtime behavior nor WCAG conformance.
