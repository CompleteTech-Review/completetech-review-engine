# Scheduled native health stop and replacement cycle

[`scheduled-health-stop-resume.test.ts`](../../packages/model-registry/test/scheduled-health-stop-resume.test.ts)
exercises stopping `createRuntimeProbeSchedule` mid-cycle over the scheduled native
health fixture (`createScheduledNativeHealthFixture`) and creating a replacement
schedule over the same `RegistryRuntime` and in-memory registry store.

## What is tested

- **Mid-cycle stop and cleanup drain:** The first model finishes both transport
  checks (structured output and stream completion) and commits a `passed` record.
  `stop()` is called while the second model's transport request is still waiting.
  The test asserts that the transport signal is aborted, `stop()` does not resolve
  until cleanup settles, and advancing fake timers past multiple intervals triggers
  no late writes or extra transport calls.
- **No fabricated success on late resolution:** A second test resolves the held
  transport with a valid HTTP 200 structured JSON payload after `stop()` has aborted
  it. Neither a `passed` nor a `failed` probe record is written for the interrupted
  model, and its health remains `unknown`.
- **Preserved observation and fallback eligibility:** Before the replacement cycle,
  the first model retains its committed `passed` record and `healthy` status, the
  second model stays `unknown` and is rejected as `unavailable` by
  `decideFallbackSubstitution`, and fallback selects the first model. After a
  successful replacement cycle completes over the same runtime and store, the first
  model keeps its original record plus the new `passed` observation, the second model
  has one `passed` record (from the replacement cycle only), and fallback selects
  the preferred second model.
- **Independent tenant isolation:** A second tenant sharing the exact same model
  references (`modelId` and `modelVersion`) is served by the same `RegistryRuntime`
  and tenant-scoped store wrapper. It receives no probe records, stays `unknown`,
  remains ineligible for fallback (`no_candidate`), and has ordinary `invoke()`
  admission rejected as `unhealthy` without any transport call.

## Reproduction command

Run with fake timers and local stubbed transport responses under
[ADR 0012](../adr/0012-provider-source-activation-boundary.md):

```bash
pnpm --filter @ctr/model-registry exec vitest run --maxWorkers=1 test/scheduled-health-stop-resume.test.ts
```

## Limits of this evidence

- All transport responses are local stubbed `fetch` responses using a synthetic
  credential and synthetic activation review under ADR 0012. This does not verify
  live provider conformance, network timeouts, credentials, or legal/retention
  eligibility.
- The registry store is an in-memory tenant-scoped wrapper around
  `createScheduledNativeHealthFixture()`, not PostgreSQL with row-level security.
  Concurrent database transactions and durable cross-process scheduling remain
  unverified here.
- `createRuntimeProbeSchedule` is process-local. Deployable scheduling, multi-instance
  coordination, and real wall-clock timer behavior are out of scope for this offline
  Vitest evidence.
