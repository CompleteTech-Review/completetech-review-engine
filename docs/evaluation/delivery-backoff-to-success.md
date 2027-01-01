# Delivery backoff to confirmed recovery

`apps/worker/test/delivery-backoff-to-success.test.ts` runs one delivery (`id: 481`)
through three confirmed failures, an accepted redrive, a pending window spanning
multiple five-minute ticks, and confirmed recovery using `startDeliverySchedule`,
`resolveDeliveryAttempt`, `createClaimAndRedrive`, and `decideDeliveryRedrive` with
fake clock, listing, store, sink, alert, and metrics seams.

## What is exercised

- **Per-App isolation with a shared numeric ID**: both `review` and `planner`
  observe delivery ID `481`. `review:481` progresses from failure to confirmed
  recovery while `planner:481` stays failing (`statusCode: 500`) across every tick.
- **Backoff and alert progression (`review:481`, `baseDelayMs = 300_000`, `maxDelayMs = 1_200_000`)**:
  - Starts with one confirmed failure at `t = 0`.
  - Tick 1 (`5m`): dispatches `review-req-1` (`accepted`). The dispatch remains
    unresolved and `decideDeliveryRedrive` returns `kind: 'unresolved'`, confirming
    accepted dispatch is distinct from confirmed success.
  - Failure #2 confirmed via `resolveDeliveryAttempt` at `5m`; retry delay doubles to
    `10m` (`retryAt = 15m`). Tick 2 (`10m`) waits; Tick 3 (`15m`) dispatches
    `review-req-2`.
  - Failure #3 confirmed via `resolveDeliveryAttempt` at `15m`; `alert` becomes
    `true` and delay doubles to `20m` (`retryAt = 35m`). Ticks 4–6 (`20m`, `25m`,
    `30m`) alert and wait.
  - Tick 7 (`35m`): dispatches accepted redrive `review-req-3` while continuing to
    alert.
- **Pending request spanning multiple five-minute ticks**:
  - Ticks 8–10 (`40m`, `45m`, `50m`) keep `review-req-3` unresolved. Each tick
    records `observed_failures: 1, accepted_requests: 0, alert_conditions: 1, unavailable_work: 1`
    for `review` and sends no duplicate dispatch.
- **Confirmed recovery and listing transition**:
  - `resolveDeliveryAttempt` confirms `review-recovered` (`outcome: 'succeeded'`) at
    `50m`, clearing `unresolvedRequestIds` while retaining all three prior `'failed'`
    attempts in the store.
  - Tick 11 (`55m`), before the fake listing changes from `500` to `200`, still reads
    history and emits an alert for the three historical failures, with zero retries
    and zero `unavailable_work`.
  - Switching only `review`'s fake listing to `statusCode: 200` (`redelivery: true`)
    stops history reads, alerts, and retries for `review:481` on Tick 12 (`60m`),
    recording `[0, 0, 0, 0]` for `review` while still writing the `200` observation
    to `sink.record`.
- **Scheduler restart**:
  - Stopping the first scheduler clears its interval handle. Starting a new
    `startDeliverySchedule` instance against the same store and fake listing keeps
    `review:481` quiet on Ticks 13–14 (`65m`, `70m`) with zero additional history
    reads, alerts, or retries, while `planner:481` continues to be read, alerted,
    and reported as `[1, 0, 1, 1]`.
- **Exact assertions**: every tick asserts the exact per-App metric sequence
  (`observed_failures`, `accepted_requests`, `alert_conditions`, `unavailable_work`)
  and every `sink.record` observation write.

## Reproduction command

Run the single Vitest file with one worker (from the repository root):

```bash
pnpm --filter @ctr/worker exec vitest run --maxWorkers=1 test/delivery-backoff-to-success.test.ts
```

## Limits of the evidence

- **In-memory fakes only**: the clock, delivery store and lock, request sender,
  listing reader, status sink, alert notifier, and metrics sink are all in-memory
  fakes. No PostgreSQL database, Temporal worker, migration, or durable lock is
  exercised.
- **No live GitHub App or network calls**: no GitHub App JWT minting, REST delivery
  listing, redelivery POST request, or real webhook delivery runs.
- **No production code changes**: this covers offline verification of the existing
  `startDeliverySchedule`, `resolveDeliveryAttempt`, `createClaimAndRedrive`, and
  `decideDeliveryRedrive` modules. Real transport retries, cross-process locking,
  alert delivery channels, and metrics export remain unverified here.
