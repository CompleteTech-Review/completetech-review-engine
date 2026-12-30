# Specialist stage preflight monotonic clock deadlines

The in-flight response deadline suite in `packages/model-registry/test/specialist-response-deadlines.test.ts` begins after context assembly and token estimation have already finished. It does not isolate the preflight window between admitted context retrieval, `deps.preflightInputTokens`, and `deps.runtime.invoke`.

`packages/model-registry/test/specialist-preflight-clock.test.ts` adds focused offline coverage for that preflight window through the existing `executeSpecialistStage` boundary without changing stage policy, provider registration, or worker wiring.

## Coverage

All cases use synthetic admitted context, controlled deferred promises, fake timers (`vi.useFakeTimers({ now: 0 })`), and a mocked `performance.now()` monotonic clock. Every test asserts phase order, timer cleanup (`clearTimeout` and `vi.getTimerCount() === 0`), and parent `AbortSignal` listener release (added once with `{ once: true }` and removed with the same listener reference).

- **Capture read finishes at the exact deadline before the timer runs**: holds `reader.read` until `performance.now() === timeoutMs` without firing `setTimeout`, then resolves the synthetic capture. Because `consumeSharedPrContext` checks `signal.aborted` rather than `performance.now()`, `repository.getOrCreate` still runs inside that call, and `executeSpecialistStage`'s `active()` check then returns `{ status: 'timed_out', decision: 'incomplete' }` with no `findings` field, aborts the dependency signal, prevents `preflightInputTokens` and `invoke` from starting, and cleans up the timer and parent listener.
- **Artifact retrieval finishes at the exact deadline before the timer runs**: holds `repository.getOrCreate` until `performance.now() === timeoutMs` without firing `setTimeout`, then resolves the synthetic artifact. Verifies `{ status: 'timed_out', decision: 'incomplete' }`, no `findings` field, dependency signal abort, neither `preflightInputTokens` nor `invoke` started, and timer/listener cleanup.
- **Token estimation finishes at the exact deadline before the timer runs**: holds `preflightInputTokens` until `performance.now() === timeoutMs` without firing `setTimeout`, then resolves a valid token estimate. Verifies `{ status: 'timed_out', decision: 'incomplete' }`, no `findings` field, dependency signal abort, `invoke` never started, and timer/listener cleanup.
- **Late token estimation after timer expiry**: advances the fake timer to `timeoutMs` so the stage settles as `timed_out`, then resolves the pending estimate with a valid count. Verifies timeout classification survives, `invoke` is never called, and timer/listener cleanup completed.
- **Parent cancellation during token estimation**: aborts the parent `AbortController` with a caller reason while `preflightInputTokens` is pending. Verifies `{ status: 'cancelled', decision: 'incomplete' }`, no `findings` field, dependency abort without leaking the caller's abort reason, late estimate ignored with no `invoke`, and timer/listener cleanup.
- **Token estimate over the manifest budget**: returns `manifest.document.budget.maxInputTokens + 1` from `preflightInputTokens`. Verifies `{ status: 'failed', decision: 'incomplete' }`, no `findings` field, `invoke` never started, and timer/listener cleanup.
- **Just-inside control with identical shared prefix**: completes token estimation at `performance.now() === timeoutMs - 1` using the exact same synthetic admitted context and verifies `{ status: 'completed', findings, usage }`, byte-equal `shared-prefix-only/v1` prefix messages matching the timed-out run, single `invoke` call, and timer/listener cleanup.

## Limits

- These tests use injected offline doubles for context reading, artifact storage, token estimation, and the registry runtime. They do not test live providers, real tokenizers, network cancellation, or server-side quota enforcement.
- JavaScript timers cannot preempt synchronous work on the event loop; deadline checks run only at asynchronous boundaries and timer callbacks.
- As noted in [specialist-stage.md](specialist-stage.md), this change does not activate workers, establish admission or quota authority, run live provider conformance, or complete #789.
