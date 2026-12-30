# Completed review-unit formula replay

`readCompletedReviewUnitCalculationV1` is an internal offline reader for the
calculation retained with a completed run. It accepts `unknown` input, including
data decoded after a storage round trip. It captures the version, additions,
deletions, retained preset depth factor, and review-unit total once each. Version
1 inputs are validated and recalculated by the existing v1 arithmetic. The reader
rejects unsupported versions, invalid inputs, unsafe arithmetic, and totals that
do not agree. A successful read returns the calculator's detached, frozen
calculation.

Replay uses the factor stored with the completed calculation. It does not look up
current preset factors, so changing a preset cannot rewrite the historical result.
No fallback to a current preset is possible. The reader does not select factors,
change quotes, persist records, or perform billing.

The focused tests cover JSON round trips (including zero changes), safe integer
boundaries, a changed current factor, detached immutability, single field reads,
overflow, missing fields, unsupported versions, and inconsistent totals. This is
offline verification of the pure reader only; storage integration and replay of
production completed-run records remain unverified.
