# Scheduled probe revision isolation

`packages/model-registry/test/scheduled-probe-revision-isolation.test.ts` exercises
`createRuntimeProbeSchedule` with two active versions of the same model during a
fallback rollover, using fake timers and deferred `result` and `completion` promises.
It records every scheduled `(tenantId, modelId, modelVersion)` identity and feeds
separate health observations per revision into `decideFallbackSubstitution`.

## What is verified offline

1. **Exact-revision isolation across alternating failures.** Within one tenant,
   version 1 fails and version 2 passes in cycle 1, then version 1 passes and version 2
   fails in cycle 2. `decideFallbackSubstitution` rejects the failing revision as
   `unavailable` and selects the healthy revision when both are approved, or returns
   `no_candidate` when only the failing revision is approved. An older healthy result on
   version 1 cannot stand in for the newer failing version 2.
2. **Cleanup gates the next target and cycle.** Even after a probe's `result` resolves
   successfully, advancing fake timers does not start the next target or the next cycle
   until its `completion` promise resolves.
3. **Stop between result and completion prevents the next cycle.** Calling `stop()`
   after `result` settles but before `completion` resolves aborts the active probe
   signal, keeps `stop()` pending until cleanup completes, and prevents subsequent
   targets or timer-driven cycles from starting.
4. **Cross-tenant isolation with shared model identifiers.** Repeating the schedule
   with a second tenant using the exact same `modelId` and `modelVersion` values keeps
   recorded identities and health observations separate per tenant and revision. A
   healthy revision in one tenant cannot stand in for the same revision failing in
   another tenant, and alternating failures plus stopping between `result` and
   `completion` behave identically for the second tenant.

## Scope and boundaries

- No live providers, provider activation, credentials, network calls, real wall-clock
  waits, or external services (Postgres, Temporal, S3) are used.
- Clock teardown follows `probe-runtime-schedule.test.ts`: pending promises are
  settled, `schedule.stop()` is awaited, and `vi.useRealTimers()` runs in a `finally`
  block.
- The local health observation map is a test stand-in. Durable scheduling, deployed
  periodic health readback, gateway selection integration, and live provider
  conformance remain outside this offline fixture.
