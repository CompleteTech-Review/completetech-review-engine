# Outbox pass admission

`OutboxDispatcher.dispatchOnce` now snapshots `options.reference` and
`options.signal` once before computing worker count, checking cancellation, or
reserving worker slots.

Previously, `options.reference` was read separately for the truthiness check,
the shallow copy, and the worker-count calculation. A changing getter could
reserve batch capacity for a targeted claim, turn a targeted call into a
general claim, or copy an empty object before comparing claimed leases.
`options.signal` was likewise read separately for the pre-cancellation check
and for `AbortSignal.any`, and the combined signal was created after
incrementing `activeWorkers` but outside the `try ... finally` release guard.
An exception during signal setup permanently stranded those worker slots.

Now:

- `rawReference` is read once and shallow-copied into `targetedReference` before
  capacity reservation, and worker count uses `targetedReference ? 1 : this.options.concurrency`.
- `callerSignal` is read once and checked with `callerSignal?.aborted` before
  reserving capacity.
- `AbortSignal.timeout` and `AbortSignal.any` run inside the `try ... finally`
  block that decrements `activeWorkers`, so setup exceptions cannot strand
  worker slots.
- Existing claim limits, opaque reference sends, lease fencing, retry timing,
  and counter semantics are unchanged.

`packages/queue/test/outbox-pass-admission.test.ts` exercises changing
`reference` and `signal` getters, pre-cancellation, invalid signal setup,
throwing option getters, and competing targeted and batch passes using a
recording store and deferred sender. These tests cover in-process dispatcher
admission only; they do not prove hosted queue durability or database
transaction behavior.
