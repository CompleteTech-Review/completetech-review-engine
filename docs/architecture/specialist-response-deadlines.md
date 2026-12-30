# Specialist stage in-flight response deadlines

The existing stalled-preflight test in `packages/model-registry/test/specialist-stage.test.ts` stops before `deps.runtime.invoke` is entered, so it cannot exercise what happens to an in-flight registry response after context acquisition and preflight have completed.

`packages/model-registry/test/specialist-response-deadlines.test.ts` adds focused offline coverage for that post-preflight invocation phase through the existing `executeSpecialistStage` interface without changing runtime behavior, the registry protocol, manifest rules, or provider activation.

## Coverage

All cases use controlled deferred promises, synthetic injected dependencies, and a deterministic clock (`vi.useFakeTimers({ now: 0 })` and, for the clock-without-timer case, a mocked `performance.now`). Each case records phase order to confirm that `context` and `preflight` completed before `invoke` began.

- **Timeout during invocation with an uncooperative dependency**: advances time to `timeoutMs - 1` (still pending, signal active) and then to `timeoutMs`. Verifies the dependency `AbortSignal` fires once with an `Error`, the stage settles promptly to `{ status: 'timed_out', decision: 'incomplete' }` without waiting for the hanging invocation, late valid findings are ignored, and the timer and parent abort listener are released.
- **Parent cancellation during invocation with an uncooperative dependency**: aborts the parent `AbortController` before the deadline while `invoke` ignores its signal. Verifies cancellation propagates to the dependency signal without leaking the parent's abort reason, the stage settles promptly to `{ status: 'cancelled', decision: 'incomplete' }`, late valid findings are ignored, and the timer and parent abort listener are released.
- **Late invocation rejection after timeout or cancellation**: verifies the final classification remains `timed_out` or `cancelled` and is not overwritten to `failed`.
- **Deadline reached on the monotonic clock before the timer callback fires**: resolves valid findings at `performance.now() === timeoutMs` without firing `setTimeout`. Verifies the stage rejects those findings as `timed_out`, aborts the dependency signal, and releases the timer and parent listener.
- **Success just inside the deadline**: resolves valid findings at `timeoutMs - 1`. Verifies the dependency signal is still active when the response arrives, the stage returns `{ status: 'completed', findings, usage }`, and the timer and parent listener are released.
- **In-flight rejection with a misleading string (`'timed_out'`)**: verifies the stage classifies it as `{ status: 'failed', decision: 'incomplete' }` and releases the timer and parent listener.

## Limits

- These tests exercise injected offline doubles for the context reader, preflight, and registry runtime. They do not test live provider adapters, network socket cancellation, HTTP/gRPC transport abort behavior, or real server-side billing/quota stopping when a remote call continues after abort.
- JavaScript timers cannot preempt synchronous work on the event loop; deadline enforcement depends on asynchronous boundaries and timer callbacks.
- As noted in [specialist-stage.md](specialist-stage.md), this coverage does not activate a worker, establish admission or quota authority, run live provider conformance, or complete #789.
