# Scheduled reconciliation attribution

`apps/worker/test/scheduled-reconciliation-attribution.test.ts` composes the
five-minute `startDeliverySchedule`, a completeness-aware listing reader,
`createBoundDeliveryStatusSink`, and a recording tenant-scoped writer. Its local
clock and in-memory resolver, writer, history, and metrics keep external systems
out of the exercise.

Both apps report REST delivery ID `7`, but the trusted bindings route it to
different tenants and ingress references. The writer records those as separate
rows. Review also reports ID `8` without a resolvable binding and repeats ID `7`
with a conflicting status. The writer keeps the first review row and rejects the
conflicting replay; neither failure prevents the sweep from evaluating distinct
unsuccessful delivery IDs against authoritative history.

On the first interval, review has two distinct failed observations, one accepted
redrive for ID `7`, no alert condition, and three unavailable items: the
unresolved binding, the rejected conflicting replay, and unavailable history for
ID `8`. Planner has one failed observation and zero accepted, alert, or
unavailable items. The existing history rule allows review ID `7` to proceed
because its confirmed failure is due for retry. ID `8` cannot proceed because
its authoritative history is unavailable. Planner ID `7` has a confirmed
success and does not proceed to redrive.

On the next interval, the resolver is restored and the conflicting replay is
removed. Review reports two observed failures and zero unavailable items; planner
again reports one observed failure and zero unavailable items. Review ID `8` is
now written. The exact repeat of review ID `7` and planner ID `7` does not create
additional writer rows, so the three unique app and observation records remain
the complete writer contents. The history returned on recovery confirms success
for both review deliveries, so neither proceeds to redrive on that interval.

These are local integration assertions for binding attribution, sweep eligibility,
and per-run metrics. They do not add database status mapping, change alert policy,
or establish live resolver, database writer, exporter, or GitHub behavior.
