# Scoping release evidence snapshot

`compareScopingReleaseCaseDeltas` first copies its input into owned plain data. Accessor
properties, non-plain objects, sparse arrays and cyclic values are rejected. The aggregate
gate, case scores and per-case explanations all use that same snapshot, so requirement and
contradiction labels or completed rounds cannot change between validation and reporting.

Complete baseline/candidate case pairs include sorted named misses and recoveries. Their
counts are checked against the scored covered-requirement and caught-contradiction totals.
Incomplete pairs retain `null` deltas. Caller-provided tolerances and the public result
shape are unchanged.

See [Scoping release case deltas](./scope-case-release-deltas.md) for the result fields and
local usage example.
