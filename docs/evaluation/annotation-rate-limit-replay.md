# Aggregate annotation rate limit replay

`packages/evaluation/test/annotation-rate-limit-replay.test.ts` runs the aggregate check lifecycle through the check client and its real per-installation write queue. The queue uses a synthetic clock, and a local transport records each request and accepted annotation payload separately. No network call or wall-clock sleep is involved.

The replay accepts annotation batch one (50 items), then returns HTTP 429 with `Retry-After: 5` for batch two. It verifies that batch one is accepted once, the rejected second batch is not counted as accepted, and the lifecycle reports `update_uncertain`. A repeated completion is refused for reconciliation without sending another request. A queued write for that installation is canceled during the pause and never reaches the transport; an independent installation completes without waiting. Another permitted write to the throttled installation dispatches no earlier than five seconds after the 429.

Run the focused replay with:

```bash
pnpm --filter @ctr/evaluation exec vitest run test/annotation-rate-limit-replay.test.ts --maxWorkers=1
```

This proves the client and lifecycle behavior against the modeled local transport, including queue timing and accepted-versus-attempted payloads. It does not establish GitHub's live behavior or remote idempotency. Reconciliation of an uncertain check remains an external responsibility.
