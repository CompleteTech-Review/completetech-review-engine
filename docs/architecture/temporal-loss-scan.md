# Temporal loss scan rehearsal

The worker reconciliation fixture composes `reconcileReviewTransports` with
`createTemporalHandoffClient` and a locally owned `TemporalHandoffPort`. It uses
53 retained handoffs to fill one 50-row page and cross into a shorter second
page. Its rows represent accepted executions with pinned run IDs. The first
status read for one accepted execution fails, simulating worker loss during an
unavailable Temporal service. The scan also encounters an absent execution
description, a running execution and a conflicting proof before a later
matching terminal observation is available.

Fake timers exercise the five-second scan interval and cursor wraparound. A new
scanner instance uses the same retained fixture store after the first instance
stops. Unconfirmed rows receive no reconciliation write. Repeated verified
observations result in one durable transition in the fixture. The test asserts
zero workflow starts. There are no review execution or debit ports in the
fixture, so it also verifies that the scan does not call those operations.

Run locally with:

```bash
pnpm --filter @ctr/worker exec vitest run test/temporal-loss-scan.test.ts --maxWorkers=1
```

This is a deterministic local adapter and retained-store rehearsal. It
establishes pagination, verified terminal status gating, scanner restart
behavior and fixture idempotency for these cases. It does not use real Temporal
infrastructure, establish production recovery behavior, or verify deployed
storage and worker configuration.
