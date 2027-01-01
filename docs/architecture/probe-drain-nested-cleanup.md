# Nested cleanup draining in capability probes

`probeProviderCapabilitiesWithCompletion` separates the settlement of `result`
from the settlement of `completion`. Its drain loop repeatedly awaits
`Promise.allSettled(pending)` while `pending.size` is non-zero, so adapter work
registered via `trackCompletion` while previously tracked work is finishing
stays inside the drain boundary.

## Verification coverage

[`packages/provider-runtime/test/probe-drain-nested-cleanup.test.ts`](../../packages/provider-runtime/test/probe-drain-nested-cleanup.test.ts)
exercises this contract using a conforming synthetic `mock` adapter with
deferred promises, deterministic barriers, and an instrumented async stream
iterator:

- **Successful completion with nested registration.** The probe `result`
  resolves with a `ctr-provider-text-json/v1` receipt before cleanup finishes.
  The first tracked task registers a second cleanup via `trackCompletion` as it
  completes; `completion` stays pending until the iterator `return()`, the
  first task, and the nested cleanup have all settled.
- **Opposite settlement order.** Settling the nested cleanup before the first
  task and iterator `return()` still keeps `completion` pending until every
  tracked task finishes.
- **Invalid terminal events with rejected cleanup.** Non-stop `finishReason`,
  output token counts above the probe limit (`64`), and events emitted after
  `completed` each reject `result` with `ProviderError` (`output_invalid`)
  without producing a receipt. Both the first task and iterator `return()`
  reject while a nested cleanup remains pending; `completion` waits for all
  tasks, resolves cleanly, and records zero unhandled rejections.
- **Caller cancellation during iteration.** Aborting during a pending
  `stream.next()` rejects `result` with `ProviderError` (`cancelled`). The
  delayed iterator `return()` registers a nested cleanup before rejecting, and
  both the delayed `return()` and nested cleanup are awaited with zero unhandled
  rejections.
- **Independent concurrent probe isolation.** Running a second probe while the
  first is held on pending nested cleanup lets the independent probe resolve its
  own receipt and drain its `completion` normally without affecting or being
  blocked by the first probe's drain state.

## Limits

- All adapter calls, streams, and cleanups are synthetic and in-process; no live
  provider endpoint, cloud account, network call, or registry mutation is
  exercised.
- This note verifies cleanup draining for the existing text/JSON capability probe
  only. It does not add new capabilities, record receipts to the registry, or
  prove tool-call or context-limit probing for issue #334.
