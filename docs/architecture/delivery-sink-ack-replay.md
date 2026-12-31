# Delivery status sink post-commit acknowledgement replay

`apps/worker/test/delivery-sink-ack-replay.test.ts` verifies how the five-minute
delivery schedule behaves when a `DeliveryStatusSink` commits a row and then
rejects its acknowledgement, contrasted with a pre-commit rejection that leaves a
row genuinely missed until the next pass.

The test runs offline with no network access and leaves production scheduling
(`apps/worker/src/delivery-schedule.ts`) unchanged. It drives the real
`startDeliverySchedule`, `sweepDeliveries`, `observeDeliveriesWithCompleteness`,
`decideDeliveryRedrive`, and `createClaimAndRedrive` code using a manual clock,
deterministic deferred barriers, and a wrapper around
`InMemoryDeliveryStatusFixture`.

## Setup

- Interval: `300_000` ms (5 minutes).
- Backoff: `baseDelayMs = 300_000` ms, `maxDelayMs = 600_000` ms.
- Shared numeric delivery ID `4201` appears in both `review` and `planner` with
  separate status observations and separate authoritative histories:
  - `review:4201` (`statusCode: 502`): 2 confirmed failed attempts at `t = 0`,
    no unresolved requests (`retryAt = 600_000` ms). On tick 1, the sink commits
    the row to `InMemoryDeliveryStatusFixture` and then rejects after a barrier.
  - `review:4202` (`statusCode: 503`): 1 confirmed failed attempt at `t = 0`,
    pre-existing unresolved request `rev-4202-pending`. On tick 1, the sink
    rejects _before_ calling `fixture.record`.
  - `planner:4201` (`statusCode: 500`): 1 confirmed failed attempt at `t = 0`,
    no unresolved requests (`retryAt = 300_000` ms). Commits cleanly on tick 1.

## Expected metrics and persisted rows by tick

| Tick | Clock (`ms`) | App       | `observed_failures` | `accepted_requests` | `alert_conditions` | `unavailable_work` | Key behavior                                                                                                                                                                                    |
| ---- | -----------: | --------- | ------------------: | ------------------: | -----------------: | -----------------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    |    `300_000` | `review`  |                 `2` |                 `0` |                `0` |                `3` | `4201` commits then ack-rejects (`sinkFailed`); `4202` rejects pre-commit (`sinkFailed`) and is unresolved (`+1`); `4201` waits until `600_000` ms. Overlapping tick during barrier is skipped. |
| 1    |    `300_000` | `planner` |                 `1` |                 `1` |                `0` |                `0` | `4201` commits cleanly and claims `req-1` (`unresolved`).                                                                                                                                       |
| 2    |    `600_000` | `review`  |                 `2` |                 `1` |                `0` |                `1` | Replay of `4201` is an idempotent no-op and claims `req-2`; replay of `4202` persists the missed row and stays unresolved (`+1`).                                                               |
| 2    |    `600_000` | `planner` |                 `1` |                 `0` |                `0` |                `1` | Replay of `4201` is an idempotent no-op; `req-1` stays unresolved.                                                                                                                              |
| 3    |    `900_000` | `review`  |                 `2` |                 `0` |                `0` |                `2` | Both `4201` (`req-2`) and `4202` (`rev-4202-pending`) stay unresolved; no duplicate dispatches.                                                                                                 |
| 3    |    `900_000` | `planner` |                 `1` |                 `0` |                `0` |                `1` | `4201` (`req-1`) stays unresolved; no duplicate dispatch.                                                                                                                                       |

After tick 1, `fixture` holds `review:4201` and `planner:4201` (distinct keys
despite sharing numeric ID `4201`), while `review:4202` is absent. After tick 2
and tick 3, `fixture` holds all three rows with no duplicates.

A second test confirms that if a replay after a post-commit ack rejection carries
a conflicting `statusCode` (`503` vs committed `502`), the fixture rejects the
write, preserves the committed `502` row, and reports `unavailable_work = 1`
without alerting.

## Replay cannot create confirmed attempts or alerts

Across all three ticks, `review:4201` is observed failing three times, commits
once behind a rejected acknowledgement, replays twice, and has one redrive
request accepted. Its authoritative history remains at 2 confirmed failed
attempts, `alert_conditions` remains `0`, and `notifyAlert` is never called.
Only confirmed attempt evidence — not status observations, sink replays, or
accepted redrive claims — counts toward the three-failure alert threshold.

## Limits

This is an offline, process-local check using `InMemoryDeliveryStatusFixture`, a
manual clock, and an in-memory history/lock double. It does not prove database
transaction durability, real GitHub REST listing behavior, production metric
exporter wiring, cross-process lock serialization, or live alert delivery.
