# Stage retry decision

`decideStageRetry` classifies a recorded failed attempt without performing work,
reading a clock, sleeping, or mutating its input. The caller supplies the same
workflow key, version and stage ID in the run pin and checkpoint. The helper
checks equality but cannot verify that either pin identifies the immutable document
or interpreter. The caller must bind these values, the checkpoint, policy and run
identity durably to the correct tenant and workflow. Attempts count all executions,
including the failed one; `maxAttempts` includes the initial execution.

For transient and rate-limited failures, a caller-supplied nonnegative integer delay
is added to the supplied current time. Both timestamps are nonnegative safe integer
epoch milliseconds. A retry is eligible strictly before the overall deadline, never
at or after it. Attempt exhaustion takes precedence over deadline exhaustion. The
helper rejects malformed pins, counts, timestamps, classifications and delays. It
returns permanent failure, cancellation and an unknown side-effect outcome as distinct
terminal decisions even when the deadline has passed. Unknown outcomes require
reconciliation before another external write; a failed call alone does not prove the
side effect was absent. No result represents review approval.

To replay exactly, persist and reuse the entire decision input, including the clock
value, delay and policy, as well as the checkpoint. A fresh clock value can produce a
different decision. This helper does not persist state, classify provider errors,
choose backoff, coordinate concurrent dispatch, enforce authorization, implement a
circuit breaker, or wire Temporal. The future interpreter must atomically coordinate
attempts and checkpoints, recheck cancellation and the deadline at dispatch, and
reconcile ambiguous effects. Circuit-breaker persistence and opening on repeated
provider failures remain open.
