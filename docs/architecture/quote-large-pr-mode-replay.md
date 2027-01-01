# Quote and large PR mode replay

This offline replay checks a reviewer facing estimate against
`executeOfflineLargePrReview` using the same synthetic file inventory. The test
calculates snapshot review units through `calculateSnapshotReviewUnitsV1`, then
calls `presentReviewQuote` before invoking the offline runner. This preserves the
intended pre-run order and keeps the quote and execution inputs comparable.

The synthetic inventory demonstrates that formula v1 units equal
`(additions + deletions) × presetDepthFactor`. Changing preset depth changes the
unit estimate while leaving changed-line size unchanged. Repartitioning the same
totals among files likewise leaves the automatic mode decision unchanged. The
decision boundary is exact: totals at the automatic limit run full review;
totals above it produce a summary-only result unless an affirmative decision is
bound to the current head. A high depth factor by itself does not trigger the
size warning; `presentReviewQuote` compares changed lines with the automatic
limit, not review units with that limit.

For oversized inputs, a missing, negative, or stale-head decision keeps the
result summary-only and marks required review incomplete. An affirmative
current-head decision runs the mock review, whose input is asserted to carry the
supplied head SHA. The quote for a later smaller push is recalculated from that
push's inventory instead of reusing the prior estimate.

These are local synthetic inputs. They establish neither an authorized GitHub
trigger nor a live quote, billing, publication, check write, or production
execution path. The selector's same-head decision contract is exercised without
claiming that an owner-authorized trigger exists.
