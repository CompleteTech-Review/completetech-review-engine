# Observed mock stage deadlines

The worker runs the fixed mock stage and the observed mock stage sequentially
under one absolute wall clock deadline. Before each launch it passes the smaller
of the remaining budget and the per-stage 10 second cap. A non-completed result
from the first stage stops the sequence, so the observed stage cannot run after
a failed, timed out or cancelled first stage.

The sequence checks cancellation and expiry again after the final stage settles.
This catches stages that return a completed result after ignoring cancellation or
finishing after the deadline. In either case the worker returns an incomplete
cancelled or timed out result without carrying the late stage's result or
publication. A failure from the second stage is returned directly; evidence from
the successful first stage is never substituted.

`apps/worker/test/mock-stage-sequence.test.ts` exercises the sequence directly
with controlled stage promises and a fake clock. It covers the shared remaining
budget, stopping after first-stage failure or cancellation, second-stage failure,
expiry or cancellation while the final stage settles, and preservation of the
single-stage unobserved path and blocking decisions. The integration coverage
for persisted observed runs remains in
`apps/worker/test/mock-execution.test.ts`.
