# Probe late completion lifetimes

The test suite in
[`packages/provider-runtime/test/probe-late-completion.test.ts`](../../packages/provider-runtime/test/probe-late-completion.test.ts)
exercises `probeProviderCapabilitiesWithCompletion` with a controlled fake
`ProviderAdapter` whose invocation, stream `next()`, stream `return()`, and
`trackCompletion` work are driven by explicit deferred barriers.

## Caller lifetime contract

`probeProviderCapabilitiesWithCompletion` returns two distinct promises:

- **`result`** — settles as soon as the probe finishes, fails, or is cancelled
  by the caller's `AbortSignal`. A cancelled probe rejects with a
  `ProviderError` of kind `cancelled` and produces no passing
  `ctr-provider-text-json/v1` receipt.
- **`completion`** — drains every promise registered through
  `trackCompletion`, including in-flight `Operation.wait` work, iterator
  closure via `Operation.cleanup`, and additional cleanup registered after
  `result` has already settled but before earlier work completes.

Callers that own cancellation teardown, worker shutdown, or resource accounting
must await **`completion`** (after observing or handling `result`) before
assuming adapter work has stopped. Awaiting only `result` is insufficient when
an adapter continues releasing state after abort. `completion` resolves once all
tracked work settles and absorbs cleanup rejections so one failing cleanup does
not orphan another outstanding operation or emit an unhandled rejection.

## What this suite verifies

- **Late cleanup from a delayed invocation.** When cancellation rejects
  `result` while a structured `invoke` is still pending, cleanup registered via
  `trackCompletion` before the invocation resolves keeps `completion` pending
  until that late cleanup settles. Streaming does not start after cancellation.
- **Pending stream read followed by delayed iterator closure.** Cancelling
  during a pending `stream.next()` rejects `result` immediately while starting
  `stream.return()`. `completion` stays pending after `next()` resolves until
  `return()` and any cleanup it registers have settled.
- **Cleanup rejection alongside outstanding work.** A rejection in either a
  directly tracked cleanup promise or `stream.return()` is handled without
  emitting an `unhandledRejection` event and without prematurely settling
  `completion` while another tracked promise remains pending.
- **Independent concurrent probes.** A concurrent successful probe earns its
  passing `ctr-provider-text-json/v1` receipt and drains its own `completion`
  promise even while a cancelled probe remains blocked on late cleanup.

## Scope and limits

- All tests use a local synthetic adapter and deterministic deferred promises;
  no live provider endpoint, transport implementation, registry write, or
  [ADR 0012](../adr/0012-provider-source-activation-boundary.md) activation
  path is exercised or modified.
- Passing these tests verifies only the completion-draining contract of
  `probeProviderCapabilitiesWithCompletion`, not live adapter conformance or
  transport-level socket cleanup.
