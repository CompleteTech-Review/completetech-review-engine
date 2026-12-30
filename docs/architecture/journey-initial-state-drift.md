# JourneyWise initial state drift

`compareJourneyInitialStateDrift` compares two caller-normalized snapshots. Each
snapshot declares completeness, an inventory of states by caller-declared flow
ID, named entry points and transitions. Flow ID is part of both entry and state
identity, so equal names or state IDs in different flows do not collide. Exact
duplicate transitions collapse; duplicate state identities or entry names within
a flow are invalid.

For complete snapshots, an entry present before but absent after is reported as
`removed-entry`. An entry with the same `(flow ID, name)` and a different state
is reported as `retargeted-entry`. For an entry retained at the same state, the
comparator traverses the before and after graphs independently and reports each
previously reachable state no longer reachable from that entry. Reachability is
bounded breadth-first traversal, so cycles and self loops terminate and alternate
paths preserve reachability. A transition whose destination is absent from the
head snapshot's complete state inventory is reported as `missing-destination`
and cannot establish reachability. Missing source states likewise cannot
establish a path.

Inputs are bounded to 1,000 flows, 10,000 state records, 5,000 entries and 20,000
transition records per snapshot; labels are nonempty, trimmed and at most 128
characters. Incomplete snapshots yield one `inconclusive` diagnostic after both
snapshots are validated. Results are deterministic and carry only
`model_inferred` evidence. The caller supplies normalized snapshots, stable
identities and truthful completeness flags. This helper does not execute a
browser, infer product intent, or decide whether an intentional entry change is
a test failure.
