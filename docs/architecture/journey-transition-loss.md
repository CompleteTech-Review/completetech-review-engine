# Journey transition loss

`compareJourneyTransitionLoss` compares two caller-normalized flow graph snapshots
entirely in memory. Each edge identifies a flow ID, source state, user action and
destination state. Flow IDs are part of identity, so equal state labels in separate
flows do not collide. Edge order is ignored and exact duplicate records collapse.

A base edge whose `(flow ID, source state, action)` has no head entry is reported
as `removed-transition`, even if another route still reaches its destination. When
that action key has exactly one destination on each side, a differing destination
is reported as `changed-destination`. For keys with multiple destinations, removed
members are reported individually as `removed-alternative`; this preserves
nondeterministic alternatives without selecting a preferred path. Added actions
and added destinations are not losses. The comparator does not infer that renamed
states correspond, so a rename can appear as a removed edge and an addition.

The caller must supply normalized labels and truthful `complete` flags. Labels are
compared exactly, including case; surrounding whitespace and control characters
are rejected. Each graph is bounded to 5,000 edge records and each label to 128
characters. A partial graph yields one `inconclusive` diagnostic after both sides
are validated. Invalid and oversized inputs throw generic bounded errors. Results
are deterministic and capped at `model_inferred`; the helper does not inspect UI
code, run browser automation, emit analytics, assess product intent, execute tools,
publish shared exports or claim CI evidence. The inputs and their binding to a
revision are caller responsibilities.
