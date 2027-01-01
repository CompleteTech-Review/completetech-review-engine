# Outbox backoff at the retry ceiling across dispatcher replacement

This offline, deterministic Vitest suite exercises `OutboxDispatcher` backoff
and fencing across repeated instance replacements after many consecutive send
failures. It uses a controlled in-memory `OutboxStore` with persisted attempt
counts, decimal-string `bigint` lease epochs, lease expiry, and a fake clock,
paired with an opaque-reference queue stub. Production code and live services
are unchanged.

## Covered cases

With `batchSize: 4`, `concurrency: 2`, `leaseMs: 5_000`, `deadlineMs: 1_000`,
`initialRetryMs: 1_000`, and `maxRetryMs: 300_000`,
`packages/queue/test/outbox-retry-ceiling-restart.test.ts` verifies three
scenarios:

1. **Crossing the retry ceiling with a newly failing sibling row.** An aged row
   starts at persisted `attempt: 7` (`epoch: 7n`) and fails with alternating
   definite (`'failed'`) and uncertain (`'unknown'`) `QueueError` outcomes under
   a new `OutboxDispatcher` on every pass. Recorded defer delays are exact:
   `128_000` (attempt 8), `256_000` (attempt 9), `300_000` (attempt 10, capped),
   and `300_000` (attempt 11, capped). Each due time refuses claims `1 ms`
   early. A sibling row starting at `attempt: 0` (`epoch: 0n`) runs alongside it
   and backs off independently (`1_000`, `2_000`, `4_000`) with no attempt
   leakage. Both rows confirm under their original `{ version: 1, id }`
   references. Fixed-label `onEvent` records match the thrown outcomes and
   reasons independently of the returned dispatch counters.
2. **Clamping at and past exponent 30.** An aged row starts at `attempt: 29`
   (`epoch: 29n`) and runs through attempts `30`–`33` (exponent `29`, exponent
   `30`, and two attempts clamped past exponent `30`) with alternating `'failed'`
   and `'unknown'` outcomes. Every recorded `delayMs` is a finite integer equal
   to `maxRetryMs` (`300_000`), and no claim succeeds `1 ms` before the recorded
   due time. A newly failing sibling row still starts at `1_000` then `2_000`.
   Both confirm under their original references, and every earlier aged lease
   is rejected by both `confirm` and `defer`.
3. **Bigint epoch continuity and expired lease fencing.** A row starts at
   `attempt: 31` with `epoch: 9007199254740992n`. A stalled first pass holds
   epoch `'9007199254740993'` until lease expiry (`5_000`), refusing a
   replacement claim at `4_999`. At `5_000`, a replacement dispatcher claims
   attempt `33` (`epoch: '9007199254740994'`) with a new owner, hits an
   uncertain `'unknown'` send failure, and defers by `300_000` to `305_000`.
   When the stalled pass finishes with a definite `'failed'` error, its defer
   is rejected (`stale: 1`, `defer` event outcome `'stale'`, `send` event
   outcome `'failed'`) without altering `nextAttemptAt` or the epoch. The row
   remains unclaimable at `304_999` and confirms at `305_000` under epoch
   `'9007199254740995'` and the original reference.

## Reproduction command

From the repository root, with Node 24 and workspace dependencies installed:

```sh
pnpm --filter @ctr/queue exec vitest run test/outbox-retry-ceiling-restart.test.ts --maxWorkers=1 --reporter=verbose
```

## Recorded run

Executed with Node `v24.24.0` and pnpm `10.34.10` (`vitest v5.1.2`):

- `test/outbox-retry-ceiling-restart.test.ts`: **3 passed, 0 failed** (379 ms).
- `pnpm --filter @ctr/queue lint`: passed.
- `pnpm --filter @ctr/queue typecheck`: passed.
- `pnpm exec prettier --check packages/queue/test/outbox-retry-ceiling-restart.test.ts`: passed.

## Scope and limits

- This is a single-process, offline test using an in-memory `OutboxStore` stub
  and a fake clock. It does not prove real wall-clock delay timing, OS process
  crashes, or persistent database behavior under PostgreSQL.
- Replacing `OutboxDispatcher` instances models loss of in-memory dispatcher
  state, not a real container, host, or hosted queue restart.
- It does not exercise SQS, LocalStack, Temporal workflows, dead-letter queue
  redrive, or operator alerting.
- Both acceptance criteria for issue `#895` (hosted queue restart durability and
  poison-message DLQ alerting to an approved recipient) remain open and require
  infrastructure and operator evidence outside this offline test.
