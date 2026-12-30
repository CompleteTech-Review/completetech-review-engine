# Offline arbitration batch replay

`verifyArbitrationBatchReplay` checks a trusted original batch against an independently
retained set of arbitration records. It runs the existing
`evaluateAndRecordArbitration` path with an in-memory capturing recorder, so consensus,
evidence reference normalization and optional arbitration decisions are recomputed
using the production evaluation rules. It performs no model calls and writes no data.

Records are matched by tenant, run, head SHA and finding ID. Stored row order and object
key order do not affect the result. Each matching row is compared in full, including
evidence references, normalized assessment and verifier details, consensus and optional
arbitration outcome. Missing, duplicate, foreign, extra, changed and invalid rows produce
fixed discrepancy categories. Diagnostics include only expected finding IDs and never
copy evidence bodies or arbitrary values from retained rows. At most 100 discrepancies
are returned; `truncated` signals that more were found. Inputs over 1,000 stored rows
return a bounded invalid result.

The original batch must come from a trusted source, and the independently retained rows
must come from the authorized record store. This offline comparison does not authenticate
either source, prove historical execution, define policy, persist records, invoke models
or publish a result. Callers remain responsible for source authorization and for treating
a mismatch as a failed readback.
