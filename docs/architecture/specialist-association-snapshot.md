# Referenced issue specialist association snapshot

`evaluateReferencedIssueSpecialists` validates the trusted PR binding, issue
associations, and nonnegative read age before calling the injected Project field
reader. Before dispatch it captures the repository/PR/head binding, Project and
field IDs, age limit, trusted option mapping, and each validated issue-to-item
pair. The response is checked against those captured values, and the same issue
and item pairs build the linked issue observations passed to the routing floor.
Changes to caller-owned maps or binding objects while the read is pending cannot
redirect or widen the admitted observation.

The reader must return one complete, fresh observation for every requested item.
Freshness uses the captured age limit and the explicit `now` supplied by the
caller, or samples `Date.now()` after the read resolves when no explicit clock is
provided. This keeps the default clock tied to response validation. An empty
specialist selection contributes no linked specialists; area, condition, and
policy-mandated agents remain through the additive floor.

This is an in-process consistency guarantee for the values supplied to this
helper. It does not authenticate the binding, prove the provenance or continued
truth of issue associations and option mappings, guarantee that a Project read
is a remote snapshot, or establish production wiring. The helper performs no
Project writes and does not change routing policy.
