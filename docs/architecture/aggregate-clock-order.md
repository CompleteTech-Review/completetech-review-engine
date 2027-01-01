# Aggregate clock order

When `createAggregateCheckLifecycle` starts an aggregate check, it validates that
the `started_at` timestamp returned by the clock is a real UTC instant matching
`YYYY-MM-DDTHH:mm:ss.sssZ` by parsing it and checking that
`new Date(ms).toISOString()` round-trips to the exact string. Invalid calendar
dates such as February 30 or non-leap-year February 29 are rejected as
`CheckRunLifecycleError('configuration', ...)`.

The lifecycle retains the parsed epoch millisecond timestamp only after the
`in_progress` transition succeeds and the writer response passes identity
verification. A `start()` call that fails during preflight or before response
verification does not record a start timestamp, so a later retry retains the
timestamp from the acknowledged transition.

When `complete()` builds its request, it validates `completed_at` as a real UTC
instant and rejects any timestamp earlier than the retained start timestamp as a
configuration error. Because this check runs before preflight `get()`,
`appendAnnotations()`, and terminal `update()`, the lifecycle stays
`in_progress` with no remote side effects and can recover when called again with
a corrected clock.

Completion at the exact same millisecond as start and across UTC midnight is
allowed. Resumed lifecycles created with `existing` have no retained start
timestamp, so they skip the ordering comparison while still validating that
`completed_at` is a real UTC instant. Existing uncertainty handling, identity
checks, dashboard URL validation, and the `CheckRunWriter` protocol are
unchanged.
