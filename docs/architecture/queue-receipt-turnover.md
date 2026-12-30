# Queue receipt turnover at the polling boundary

The worker acknowledges a ready review reference only after the handoff store
records a confirmed Temporal start. A queue delete can have an unknown outcome:
the start may be committed even when the client cannot tell whether the current
receipt was removed. The next poll must therefore resolve the same reference,
load its retained handoff, and recover the existing Temporal execution instead
of admitting or starting the review again.

`apps/worker/test/queue-receipt-turnover.test.ts` exercises this sequence only
through `pollOnce`. Its in-memory queue expires visibility using a deterministic
clock and issues a new receipt on redelivery. The simulated handoff store and
Temporal history outlive fresh orchestrator instances. The assertions cover an
uncertain first delete, one admission and start, recovery with the rotated
receipt, and rejection of the stale receipt after turnover. A malformed body is
interleaved and receives only the standard 30 second backoff; it does not
resolve, change, or acknowledge the valid handoff.

This is a deterministic port-level exercise. It does not establish deployed
queue behavior, broker durability, alert routing, or behavior against a live
Temporal service.
