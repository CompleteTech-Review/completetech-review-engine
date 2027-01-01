# Outbox late defer fencing across dispatcher replacement

`packages/queue/test/outbox-late-defer-fencing.test.ts` replays the race where
an old `OutboxDispatcher` finishes a failed queue send and pauses inside
`store.defer` long enough for its lease to expire and a replacement dispatcher
to acquire the same opaque `{ version, id }` reference. The suite uses explicit
promise barriers (`gate()`), a controllable clock, and a stateful fenced
in-memory `OutboxStore` with no timers or SQS calls.

## Configuration

The replay sets `leaseMs: 5_000`, `deadlineMs: 4_000`, `initialRetryMs: 10_000`,
and `maxRetryMs: 25_000`. Keeping `leaseMs` shorter than `initialRetryMs` makes
lease expiry distinguishable from committed retry deadlines, and the attempt-2
backoff (`20_000`, giving `nextAttemptAt = 25_000` from `now = 5_000`) is
distinct from the rejected stale defer (`10_000`, which would wrongly move
`nextAttemptAt` to `15_000`).

## Scenarios

1. **Late defer after replacement confirmation** (parameterized for both
   uncertain `unknown`/`transport` and definite `failed`/`service` send
   failures): the old dispatcher stalls inside `store.defer` on epoch `'1'`. The
   store clock advances to `leaseUntil` (`5_000`), a healthy sibling reference
   is claimed and confirmed independently, and a replacement dispatcher reclaims
   and confirms the primary reference on epoch `'2'`. Releasing the delayed
   defer returns `false`, records `accepted: false`, increments `stale: 1`,
   emits `defer`/`stale`, and leaves persisted `confirmed: true`,
   `owner: undefined`, `epoch: 2n`, and `nextAttemptAt: 0` unchanged. A
   restarted dispatcher finds zero claimable work.
2. **Late defer after replacement commits a later retry deadline**
   (parameterized for `unknown`→`failed` and `failed`→`unknown` failure pairs):
   the replacement confirms the healthy sibling, acquires the primary reference
   on epoch `'2'` / attempt `2`, and commits `nextAttemptAt: 25_000` while the
   old epoch `'1'` defer (`delayMs: 10_000`) is still blocked. Releasing the
   old defer reports `stale: 1` and leaves `owner: undefined`, `epoch: 2n`, and
   `nextAttemptAt: 25_000` untouched. A stale `confirm` on epoch `'1'` is also
   rejected. After constructing a restarted dispatcher against the retained
   store state, the primary reference stays unclaimable at `15_000` and `24_999`,
   then claims on epoch `'3'` / attempt `3` at `25_000` and confirms cleanly.
3. **Late defer while replacement actively holds the lease**: releasing the old
   epoch `'1'` defer while epoch `'2'` is paused inside `queue.send` rejects
   the stale write without clearing the active owner, bumping the epoch, or
   setting a retry deadline. Releasing the replacement send confirms epoch `'2'`
   cleanly.

## Limits

This suite exercises `OutboxDispatcher` against an in-process modeled store
contract only. It does not prove database transactions, row-level locking,
concurrent SQL isolation, durable storage, real process or host restarts,
hosted SQS persistence, or dead-letter queue alerting to operators. Those
guarantees require real database, queue, and deployment evidence (see #895).
