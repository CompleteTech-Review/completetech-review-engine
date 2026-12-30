# Delivery schedule

`startDeliverySchedule` starts the existing delivery sweep on a five-minute interval,
with the first run after five minutes. Its clock and metrics sink are injected.
Ticks during an active run, including metric export, are skipped rather than queued.
The returned stop operation cancels future ticks and waits for active work to finish;
it does not cancel work already started. The caller must await it during shutdown.
This is process-local coordination, so multiple workers still require the durable
atomic claim described in [delivery sweep](delivery-sweep.md).

Each run processes Review and Planner sequentially, using the same timestamp and
exporting each app's sweep totals through the OpenTelemetry delivery sink. The
`ctr.delivery.sweep.total` histogram is created in the `ctr-runtime` meter scope
and records one observation per outcome and app. Its runtime view and export
projection both allow only the `review` and `planner` apps and the four outcomes
listed below. Its unit is `{item}` and it uses the bounded delivery histogram buckets.
Labels are limited to `review` and `planner`, and the outcomes `observed_failures`,
`accepted_requests`, `alert_conditions` and `unavailable_work`. These are per-run
values, including zero, not cumulative counters. Accepted requests mean the redrive
request was accepted for dispatch; they do not confirm that a redelivery succeeded.
Refused or ambiguous requests are unavailable work. Alert conditions can recur every run and do not
represent new notifications. The bounded listing and unavailable work mean the
values do not establish complete health. Delivery IDs and exception text are never
sent to the metrics sink. Invalid counts or labels are discarded before recording.
Sink failures are isolated, may lose individual samples, and are not retried; later
observations and intervals can recover.

The sweep already supplied counting and redrive decisions before this schedule.
Service activation, durable integrations, alert delivery, live monitoring configuration
and live verification remain outside this component. Roll back by stopping and
removing the schedule caller.
