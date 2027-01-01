# Outbox cancellation during confirmation commit

`packages/queue/test/outbox-cancel-during-commit.test.ts` exercises cancellation
between a successful `queue.send` and the dispatcher learning whether
`OutboxStore.confirm` committed, using controlled promise gates and a single
persistent in-memory `OutboxStore` shared across two `OutboxDispatcher`
instances.

## Scenarios covered

1. **Late pre-commit confirmation after takeover**: `concurrency: 1` claims a
   primary and sibling lease; the primary sends and pauses inside `confirm`
   while the sibling is still waiting to send. The first pass is aborted, its
   worker slot stays occupied (`unavailable: true`) while confirmation is in
   flight, and advancing the fixture clock to `4_999` leaves both rows leased.
   At `5_000` (lease expiry), the second dispatcher reclaims and confirms both
   rows under epoch `2`. Resolving the first confirmation afterward returns
   `false` from the owner/epoch fence, emits `{ phase: 'confirm', outcome: 'stale' }`,
   reports `{ claimed: 2, stale: 1, recoverable: 1 }`, skips sending the sibling,
   and releases the first dispatcher's worker slot. The primary reference is
   sent twice with identical `{ version, id }` fields (at-least-once delivery).
2. **Acknowledgement lost just after commit**: `confirm` commits the primary row
   and pauses before returning while the sibling waits to send. Aborting and
   rejecting the acknowledgement reports `{ claimed: 2, recoverable: 2 }` and
   emits `{ phase: 'confirm', outcome: 'unavailable', reason: 'store' }`. After
   advancing the fixture clock to `5_000`, the second dispatcher reclaims only
   the unconfirmed sibling; the committed primary is not reclaimed or resent,
   and stale leases from the first pass are rejected by the fence.
3. **Abort just before commit**: `confirm` checks the abort signal and throws
   without committing. Both rows remain unconfirmed, the slot is released, the
   second dispatcher reclaims both at lease expiry, and the stale lease is
   fenced.

## Fixture assumptions

- A single-process `PersistentInMemoryOutboxStore` models owner, decimal-string
  epoch, lease expiry (`now < leaseUntil`), and confirmation state across two
  `OutboxDispatcher` instances.
- All ordering uses controlled promise gates and a manual numeric clock; there
  are no wall-clock sleeps, Docker containers, PostgreSQL databases, SQS
  clients, or network calls.
- The recording queue asserts that only opaque `{ version, id }` references are
  sent and does not assume exactly-once transport.

These tests verify dispatcher fencing, counters, diagnostic phases, reference
continuity, and slot release in memory. They do not prove database transaction
isolation, real queue durability across service restarts, or operator alert
delivery.

## Local command

```bash
pnpm --filter @ctr/queue exec vitest run test/outbox-cancel-during-commit.test.ts --maxWorkers=1
```
