# Ingress confirmation recovery replay

`apps/api/test/ingress-confirmation-recovery.test.ts` extends the signed webhook
redelivery coverage across a lost confirmation response for both GitHub App
identities (`review` and `planner`). It exercises the real Fastify ingress
routes (`/github/webhooks/:app` via `buildApp`), raw-body HMAC-SHA256
verification, `createWebhookAcceptance`, and `OutboxDispatcher` with
`LOCAL_REFERENCE_INGRESS_LIMITS` and `LOCAL_REFERENCE_DISPATCH_OPTIONS`.

## Focused command

```bash
pnpm --filter @ctr/api exec vitest run test/ingress-confirmation-recovery.test.ts --maxWorkers=1
```

## Scenarios and what they prove

1. **Ten-second contract bounds**: confirms
   `LOCAL_REFERENCE_INGRESS_LIMITS.requestBounds.deadlineMs` (9,500 ms) is within
   the 10,000 ms contract and `LOCAL_REFERENCE_DISPATCH_OPTIONS.deadlineMs`
   (6,000 ms) sits below it. Each HTTP call in the test is checked to finish
   under 10,000 ms.
2. **Committed confirmation with lost reply (`review` and `planner`)**:
   - The controlled queue accepts the opaque `{ version: 1, id }` reference and
     the retained local store commits `state = 'queued'`.
   - Before the confirmation call returns to the dispatcher, a redelivery
     (uppercase GUID) arrives while the first result is uncertain. Because the
     store already committed `queued`, `createWebhookAcceptance` short-circuits
     and answers `202` `{ status: 'queued' }` with no second dispatch.
   - The first request's confirmation call then throws a simulated transport
     error. `OutboxDispatcher` records `phase: 'confirm'`,
     `outcome: 'unavailable'`, `reason: 'store'`, and the first request fails
     closed with `503`.
   - The HTTP app and dispatcher are closed and reconstructed over the same
     retained store and controlled queue (modeling a restart). A subsequent
     redelivery returns `202` with zero new dispatches, a background
     `dispatchOnce()` claims zero rows, and the original opaque reference,
     app identity, SHA-256 digest and raw payload bytes are unchanged.
   - A cross-app signature (`401`) and mutated body (`409`) are rejected without
     changing committed state or dispatching again.
3. **Control: uncommitted confirmation with lost reply (`review` and `planner`)**:
   - The confirmation call fails _before_ committing `state = 'queued'`.
   - While uncertain and uncommitted, a redelivery returns `503` without sending
     to the queue a second time because the lease is still active.
   - After reconstructing the app and dispatcher, redelivery before lease expiry
     still returns `503`. Once the deterministic clock advances past the lease,
     redelivery reclaims the same opaque reference under attempt 2, re-sends it
     (at-least-once), commits `queued`, and returns `202`. Original bytes and
     digest survive, and a later replay short-circuits with no extra dispatch.

## Explicit limits

This replay uses a retained in-memory local store, a controlled in-process
queue, synthetic webhook secrets and a deterministic clock. It does not exercise
a hosted queue, real GitHub App credentials, PostgreSQL transactional durability
or tenant RLS, multi-process host restarts, or downstream exactly-once review,
comment or billing execution. Those guarantees require separate integration and
deployment evidence.
