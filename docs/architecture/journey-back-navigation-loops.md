# JourneyWise Back navigation loops

`compareJourneyBackNavigationLoops` compares complete `base` and `head`
caller-normalized journey graphs for newly cyclic deterministic `Back`
navigation chains.

For each matched complete flow with a declared `entryStateId`, the helper
computes the set of states reachable from the entry through ordinary (`other`)
transitions. Disconnected states are ignored. From each reachable state, it
traces only explicitly identified `back` transitions; ordinary forward exits do
not mask a `Back` cycle. When a chain that terminated deterministically in
`base` enters a cycle in `head` (including a self-loop), the helper emits a
finding containing the sorted `cycleStateIds`, a closed `cycleWitness`, the
`pathToCycle`, and `baseTerminalStateId`. Pre-existing cycles and repaired
chains produce no finding.

All state IDs are scoped to their containing flow, so repeated state IDs across
flows do not collide. The helper does not predict browser history or infer
button semantics from UI copy.

Conditional and history-dependent `Back` destinations remain inconclusive
(`unresolved_back_destination`) unless the supplied inventory marks them
`resolved: true` with a concrete destination state ID. States with multiple
distinct resolved `Back` targets emit `ambiguous_back_destination`. Unmatched
flows, incomplete or ambiguous flow snapshots, and flows without a valid
`entryStateId` also produce deterministic diagnostics and mark the result
`inconclusive`.

Inputs are bounded to 1,000 flows, 10,000 states, and 20,000 transitions per
revision. Identifiers are bounded ASCII strings; duplicate flow or state IDs,
missing deterministic targets, and malformed fields throw
`invalid normalized input`. Findings and diagnostics are deterministically
ordered, do not mutate inputs, and are capped at `model_inferred` evidence.
The helper is internal to `@ctr/evidence` and runs strictly offline.
