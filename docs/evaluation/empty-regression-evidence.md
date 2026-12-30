# Empty regression evidence

An empty roster passed no measured comparisons, so
`receiptRegressionReport([], policy)` returns `not_comparable` with an empty
`comparisons` array and the validated policy. A `passed` report means that at least
one pair was measured and every supplied pair was comparable and within tolerance.

The policy is validated even when the roster is empty. For nonempty rosters, missing
sides, incomplete receipts, or receipts without a defined precision remain
`not_comparable`. Any measured regression keeps the overall status `regressed`, even
when other pairs are missing evidence or pass. Comparison formulas, tolerance values,
and CI enforcement are unchanged.
