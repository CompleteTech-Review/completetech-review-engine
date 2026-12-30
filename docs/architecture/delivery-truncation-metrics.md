# Delivery truncation metrics

When a caller supplies the optional `readListing` reader to `sweepDeliveries`, the
sweep uses `observeDeliveriesWithCompleteness` instead of the legacy array
`observeDeliveries` path. The legacy `list` path remains unchanged when
`readListing` is omitted.

For each app (`review` and `planner`), the observation outcome is one of `ok`,
`truncated`, or `failed`:

- A `truncated` listing adds `1` to `unavailableWork` once for that app. All
  observed unsuccessful deliveries in the truncated listing are still deduplicated
  by `(app, id)` and processed through the same per-delivery history read, redrive
  policy, alert check, and atomic claim path.
- A `failed` read remains distinct in the observation result (`read: 'failed'`),
  contributes no observed deliveries or sink writes, and adds `1` to
  `unavailableWork` once for that app. Because each app read has a single outcome,
  the same read is never double-counted.
- Sink write failures continue to add `1` to `unavailableWork` per failed row
  without changing the app's read status or suppressing history reads and retry
  eligibility checks.

## Interpreting partial totals

Because `unavailableWork` combines distinct units—truncated app reads, failed app
reads, failed sink writes, missing or invalid histories, unresolved requests, and
unavailable or failed claims—it is not a count of unique deliveries. A sweep with a
truncated listing reports partial totals for the deliveries returned within the
bounded window:

- An empty complete read (`read: 'ok'`, `observedFailures: 0`,
  `unavailableWork: 0`) does not prove overall delivery health outside the bounded
  window.
- An empty truncated read (`read: 'truncated'`, `observedFailures: 0`,
  `unavailableWork: 1` per truncated app) means no failures were observed in the
  returned slice while additional deliveries were unavailable.
- Non-zero `observedFailures`, `acceptedRequests`, or `alertConditions` alongside
  a truncated read cover only the observed failures in that sweep.

Scheduling, alert routing, metric export, production configuration, authorized
durable storage, and live verification remain outside this change.
