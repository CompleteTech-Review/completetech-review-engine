# Combined check restart replay

This offline replay joins optional specialist create reconciliation with the aggregate lifecycle restart path. The test uses local recording writers: the first aggregate instance creates and starts one `CompleteTech Review` check, then a fresh lifecycle receives its confirmed ID and observed `in_progress` status and completes that same check. Its identity, head and dashboard details URL remain stable through the transition.

The optional writer confirms `alpha`, records `beta` but loses its acknowledgement, and stops. On restart, `planAgentCheckResume` combines saved confirmations with the complete observed check inventory. It recognizes `beta` by its specialist-specific name and external ID, avoids creating either confirmed specialist again, and sends only eligible `gamma`. The skipped specialist is never sent. The aggregate record is present in the same inventory and remains distinct because its `run:<runId>` external ID does not match a specialist identity.

Additional cases cover a lost optional acknowledgement with no observed check, which remains unresolved and is not retried, and restart with optional publication disabled, which completes the aggregate but creates no specialist checks. The suite preserves the existing one-attempt behavior of `createPerAgentChecks`; the caller must reconcile uncertain writes before constructing a new attempt.

## Replay

Run the focused offline suite with:

```bash
pnpm --filter @ctr/review exec vitest run test/combined-check-restart-replay.test.ts
```

The suite uses only local writer doubles and the deterministic mock review pipeline. It does not contact GitHub or require credentials.

## Evidence limits

This demonstrates in-process behavior of the review package lifecycle and resume planner with a complete synthetic inventory. It does not prove durable inventory completeness, cross-process locking, remote GitHub acceptance, or worker/publisher wiring. Those guarantees require their owning runtime and live integration evidence.
