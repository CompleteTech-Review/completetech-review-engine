# Journey event order drift

`compareJourneyEventOrderDrift` compares caller-normalized analytics emissions
for matching journey transitions. A transition is identified by its exact
`flowId`, `stateId`, and `actionId`; transitions from different branches are
never paired. Emission identity follows
[`analytics-event-emissions`](analytics-event-emissions.md): exact event name,
relative POSIX call-site path, and positive line number. The caller supplies a
positive integer `sequence` for every emission. Sequence values define the
entire order and must be unique within a transition; input array order is not
used.

Both inventories must be complete, and each matched transition must be marked
complete. A changed-order diagnostic contains a deterministic pair of retained
emission identities whose relative order differs. Emissions present on only
one side are ignored, so a pure insertion does not count as drift. Repeated
event names at different locations remain distinguishable. Repeated identical
event/location identities are ambiguous and make that transition inconclusive.
Duplicate sequence positions also make the transition inconclusive. Invalid
event metadata or sequence values are rejected.

The helper is an internal, offline comparison of caller-provided traces. It
does not inspect source code, determine whether normalization covered a full
revision, execute an application, or infer production behavior. Results are
limited to `model_inferred` evidence and are not wired into JourneyWise runtime
or manifest execution.
