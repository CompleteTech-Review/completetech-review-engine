# Delivery resolution metric replay

`apps/worker/test/delivery-resolution-metric-replay.test.ts` composes
`startDeliverySchedule`, `resolveDeliveryAttempt`, and `createDeliveryMetrics`
with an injected five-minute interval clock, a per-app in-memory history map,
and a collecting histogram.

Both `review` and `planner` observe the same numeric delivery ID (`731`) while
keeping attempt histories, unresolved request identities, alerts, and exported
metrics scoped by app.

## Covered sequence

With `baseDelayMs = 100` and `maxDelayMs = 400`, both apps start from one
confirmed failure at `t = 0` and keep the failed delivery visible in the listing
for every tick:

1. `t = 99` vs `t = 100`: both wait 1 ms before the first backoff boundary and
   claim a retry exactly at `100`, then confirm a second failure.
2. `t = 299` vs `t = 300`: both wait 1 ms before the second backoff boundary and
   claim a retry exactly at `300`.
3. `t = 400`: both report `unavailable_work: 1` and suppress retries while the
   claimed requests remain unresolved.
4. Asynchronous confirmations resolve `review` as `succeeded` and `planner` as a
   third `failed` attempt at `t = 400`.
5. `t = 799` vs `t = 800`: `review` stays quiet with `observed_failures: 1`;
   `planner` emits `alert_conditions: 1` while waiting 1 ms before the third
   backoff boundary and then retries at `800`.
6. Replaying a `review` confirmation against `planner` is rejected without
   mutation. Replaying each app's own confirmation is idempotent and leaves
   `planner`'s newly claimed request unresolved.
7. `t = 900`: keeping the listed failure visible exports no extra retry or alert
   for `review`, while `planner` keeps reporting `alert_conditions: 1` and
   `unavailable_work: 1`.

The serialized histogram points contain only bounded `app` and `outcome`
attributes and never include the delivery ID, request IDs, or attempt IDs.

## Scope and limits

This is an offline unit test using an injected clock, in-memory history, and a
collecting histogram double. It does not exercise live GitHub requests, a
durable database or lock service, real five-minute wall-clock timers, or an
actual alert notification channel. Those require integration and production
verification outside this change.
