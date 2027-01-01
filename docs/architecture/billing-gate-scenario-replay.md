# Offline billing gate scenario replay

[`apps/worker/test/billing-gate-scenario-replay.test.ts`](../../apps/worker/test/billing-gate-scenario-replay.test.ts)
combines `decideEntitlementAdmission` with the existing ledger posting,
replay-comparison and reconciliation helpers. It uses one synthetic quote,
effective entitlement intervals for an upgrade and cancellation, and explicit
usage snapshots at each admission boundary.

The local idempotent journal posts a successful debit and an independent refund
under distinct stable movement keys. The scenario includes duplicate notifications,
a committed debit whose acknowledgement is lost, a conflicting payload for a
retained key, and a retry after cancellation. It checks admission decisions,
movement counts, all four retained legs, balanced reconciliation and final account
balances. The refund is posted after cancellation without consulting admission.

Run the focused test from the repository root:

```bash
pnpm --filter @ctr/worker exec vitest run test/billing-gate-scenario-replay.test.ts --maxWorkers=1
```

This establishes deterministic offline composition and replay behavior in the
test-local journal. It does not make processor calls or charges, and does not
establish production idempotency, durable transaction behavior, concurrency safety,
or that the live billing gate has passed. Those require production integration and
live-system evidence.
