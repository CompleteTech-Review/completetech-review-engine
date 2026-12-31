# Comprehensive specialist deadlines

`runComprehensiveSmoke` enforces each specialist's pinned `timeoutMs` as a
per-specialist deadline starting when that specialist is invoked. The timeout
is implemented internally with `setTimeout` and `clearTimeout`, so it works with
both real timers and controllable fake clocks (such as Vitest fake timers)
without changing the public signature of `runComprehensiveSmoke`.

## Behaviour

- `timeoutMs` is captured before invoking the handler, alongside
  `maxCostMicrousd`. Passing a shallow clone and capturing the value ensures a
  handler cannot extend its deadline by mutating `specialist.timeoutMs`.
- Each batch schedules its timers when that batch begins, so specialists in
  later batches receive fresh deadlines measured from their own start rather
  than from the start of the run.
- When a deadline expires, that branch is recorded as `failed`, independent
  specialists remain eligible and continue running, the evidence receipt uses
  the `timed_out` status, and `replayWorkflowGraph` prevents the `finish` node.
- Ledger records remain in deterministic sorted batch order. Measured cost
  checks (`{ evidence, costMicrousd }`) and legacy `string[]` evidence results
  are preserved.
- Early fulfillment, early rejection, and synchronous throws clear the
  associated timer immediately.
- If a timed-out handler settles later, late resolutions are discarded and late
  rejections are already attached to a handler so they do not emit unhandled
  rejection events.

## Input assumptions

- `timeoutMs` is validated by `specialistSchema` as an integer in
  `[1, 3_600_000]` milliseconds, which fits safely within JavaScript's 32-bit
  signed timer delay limit.
- Templates, applicability, mandatory identities, evidence lists, and handler
  outcomes are still caller-supplied offline fixtures.

## Limits

- Stopping the wait does not cancel or terminate external work performed by the
  handler; this runner has no cancellation token or process-isolation boundary.
- This remains an offline smoke runner and does not enforce a total workflow
  wall-clock budget, provider billing, or durable Temporal activity timeouts.
- Production scheduling, real cancellation, manifest/policy resolution, and
  acceptance against the original specification and corpus remain open.
