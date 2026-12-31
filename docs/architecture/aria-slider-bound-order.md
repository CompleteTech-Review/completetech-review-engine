# Static ARIA slider thumb order

`evaluateAriaSliderBoundOrder` is an internal AccessFirst helper in
`@ctr/evidence`. The caller supplies two normalized slider snapshots and one
ascending order per group to check. Each constraint lists stable
`orderedThumbIds` and explicitly chooses `allowEqual` for the whole order.
The same constraint applies to both revisions.

Each snapshot identifies a thumb by the case-sensitive pair `(groupId, thumbId)`.
The caller must scope group IDs across documents and bind the snapshots to
the reviewed revisions. Moving a thumb in source or reordering snapshot rows
does not change its identity. Thumbs outside the declared orders are ignored
after validation. The helper never derives membership or order from markup,
source locations or DOM proximity.

## What a diagnostic proves

- `newly_crossed` means the pair's baseline `aria-valuenow` values satisfied
  the order and its current values violate it. Both values in both snapshots
  must be numeric. A crossing retains the before and after values and locations.
- `impossible_range` means the current bounds alone rule out an ordered
  placement. The earlier endpoint gives an `aria-valuemin` and the later
  endpoint an `aria-valuemax`, each with its source location. The same ID at
  both endpoints indicates a reversed interval. Range checks are independent
  of the baseline and current values.

For each thumb, its own interval is inclusive. For every distinct pair in
the declared order, the earlier minimum must be less than the later maximum,
or equal if permitted. With continuous values these comparisons suffice.
For a nondecreasing order, each thumb can take the greatest minimum seen so
far. For strict order, the finite set of positive gaps between earlier minima
and later maxima leaves room for arbitrarily small positive increments.
The helper assumes no step size or rounding rule.

For example, `[4, 6]`, `[0, 10]`, `[1, 3]` allow each adjacent pair to fit
separately. The first thumb forces the middle thumb to at least 4, while the
last requires it to be at most 3. Comparing every earlier minimum with each
later maximum identifies the first and last thumbs as the conflicting pair.

## Coverage and limits

The `min`, `max` and `now` fields reuse
[ARIA range observations](aria-range-consistency.md). Only finite numbers
participate, including negative and fractional values. Missing, dynamic and
unsupported values supply no defaults. A missing member, unavailable value
in either revision or unknown current bound counts the group once in
`incompleteGroups`. Known endpoints can still prove a contradiction across
an unknown middle thumb. An empty result cannot establish conformance.

Each snapshot and the aggregate order references are limited to 1,000 thumbs.
Orders contain 2–32 distinct IDs to bound pairwise work and output. IDs are
at most 128 characters. Locations require repository-relative paths of at
most 512 characters and positive safe integer lines and optional columns.
Duplicate identities within a snapshot, duplicate constraints for a group,
sparse arrays and malformed inputs reject the call. Diagnostics follow group
ID, then declared later position, with range conflicts before crossings and
earlier endpoints in declared order.

Evidence is capped at Tier 0 `static_tool`. Callers remain responsible for
provenance and any WCAG mapping. This offline comparison runs no checker,
browser or keyboard simulation and makes no claim about runtime interaction.
