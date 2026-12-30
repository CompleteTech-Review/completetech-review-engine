# Recorded matrix cost and first review evidence

`packages/evaluation/test/recorded-matrix-replay.test.ts` extends the offline recorded
matrix through `combinedPresetMetricsReport`. It uses receipts produced by real
`runRecordedEvaluation` scoring and the existing in-memory evaluation store seam, then
provides synthetic PR mappings, actual cost observations, admissions, and verified
publication records to the combined report.

The report assertions cover all three exact versioned identities in the matrix:
reviewer-a with standard, reviewer-a with strict, and reviewer-b with strict. They pin
literal grouped quality values, cost totals and coverage, and first-review durations.
The fixture deliberately omits one cost observation for reviewer-a/strict and one
admission for reviewer-b/strict. Those omissions demonstrate that cost status and
first-review coverage are calculated independently per group. The shared `strict`
preset stays separated by agent identity.

After an already completed run is replayed, the test recomputes the combined report
using that replayed receipt, reordered cost observations, and a duplicate verified
publication receipt retry. The output remains identical, showing deterministic
composition and idempotent handling of that publication retry.

All inputs are synthetic and caller supplied. This test does not measure provider
spend or production GitHub publication latency, authenticate evidence, access a live
service, change production reporting, or establish release thresholds.
