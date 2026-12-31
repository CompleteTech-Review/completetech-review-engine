# Structured log consumer field alternatives

`compareLogConsumerFieldAlternatives` is a separate offline comparison for consumers
that explicitly accept one of several field declarations during a schema migration.
Each group names one event and a non-empty list of alternatives. Every alternative
states its field, required primitive type, and whether the consumer requires a
non-null value. A group is satisfied when at least one named field is declared
required, has the matching type, and is non-nullable when requested.

Fields are only considered within their group's event. Separate groups and repeated
requirements remain independent. Optional fields never satisfy a group, even when
several alternatives are listed, because optional declarations do not establish
that any one of them will be emitted. This permits dual writing during migration
and removal of an old field after a replacement is declared mandatory.

With complete inventories, an unsatisfied group reports `missing-event` when its
event is absent or `no-accepted-field` when the event exists but none of the named
alternatives meets its declaration. Its state is `existing-mismatch` if the group
was already unsatisfied in the earlier inventory, otherwise `newly-incompatible`.
If either snapshot is incomplete, the result is `inconclusive`; absence cannot be
concluded from a partial inventory. Inputs are strictly validated and bounded to
1,000 events, 10,000 fields, 1,000 consumers, 10,000 groups, 10,000 alternatives,
and 20,000 diagnostics.

This helper only compares caller-normalized schema declarations and explicit
consumer expectations. It does not inspect log payloads, infer consumer behavior,
fetch schemas, or connect to observability systems. The evidence ceiling is
`static_tool`; callers remain responsible for snapshot provenance and completeness.
The existing all-fields consumer contract remains unchanged.
