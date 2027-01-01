# Probe overlapping cleanup ownership

`packages/provider-runtime/test/probe-overlapping-cleanup-ownership.test.ts` exercises
`probeProviderCapabilitiesWithCompletion` with two simultaneous calls sharing one
scripted offline `mock` adapter. Each call is identified by a distinct synthetic model
name and receives its own `trackCompletion` callback.

## Scenarios covered

- **Independent cleanup registration:** Both overlapping calls register independent
  cleanup promises during structured `invoke` and `stream`, and each call registers
  follow-up nested cleanup work while its pending cleanup promise settles.
- **Active-stream cancellation alongside completion:** One call is aborted while its
  stream iterator is active and rejects with `ProviderError` (`kind: 'cancelled'`,
  `provider: 'mock'`) without emitting a `completed` event or producing a passing
  receipt. The sibling call finishes normally and retains only its own summed
  invocation and stream usage.
- **Opposite release orders and drain isolation:**
  - Case 1 releases the cancelled call's iterator closure before its tracked and nested
    work, while releasing the successful call's tracked and nested work before its
    iterator closure. The cancelled completion settles while the successful completion
    remains pending on its own work.
  - Case 2 reverses both orders. The successful completion settles while the cancelled
    completion remains pending on its own work.
- **Rejected cleanup handling:** Stream cleanup, nested cleanup, and iterator closure
  rejections are exercised across both calls. Both completions settle normally and a
  process-level `unhandledRejection` listener records no unhandled rejections.
- **ADR 0012 declaration:** The successful receipt keeps
  `profile: 'ctr-provider-text-json/v1'`, `evidence: 'adapter-invocation'`, and
  `unsupported: ['tool_calls']`, along with the existing `notExercised` entries.

## Reproduction

```bash
pnpm --filter @ctr/provider-runtime exec vitest run --maxWorkers=1 test/probe-overlapping-cleanup-ownership.test.ts
```

The test uses deferred promises and bounded microtask flushes rather than timers or
network calls.

## Limits of this evidence

- Offline scripted adapter only; no live provider API, credential, registry write,
  database, or loopback HTTP/SSE transport is exercised.
- Does not verify `transport.ts` socket or Undici dispatcher teardown under real
  network I/O.
- Tool calls remain unsupported per [ADR 0012](../adr/0012-provider-source-activation-boundary.md),
  and live conformance, terms eligibility, and retention evidence remain open.
