# Snapshot quote count capture

`calculateSnapshotReviewUnitsV1` reads each file's additions and deletions once.
It validates those captured values and uses the same values when building the
totals, so a property that changes between reads cannot contribute an unchecked
count. Each count must be a nonnegative safe integer and cannot be negative
zero, and each running total must remain a safe integer. The helper then applies
the existing v1 formula and returns its frozen result.

This is a local consistency guarantee for the values observed during one
calculation. It does not authenticate the caller's snapshot or establish that
the supplied files came from a trusted pull request. Callers remain responsible
for establishing snapshot authority and selecting the preset depth factor.
