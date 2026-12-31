# JourneyWise terminal step distance

`compareJourneyTerminalStepDistance` compares caller-normalized journey flow graphs
from two revisions to find successful terminal destinations that remain reachable in
both revisions yet require strictly more user actions in the head flow. Each edge
carries a caller-classified `trigger`: `automatic` edges cost `0` user actions and
`user` edges cost `1`. Flow IDs and state IDs are stable identities.

Both flows must be `complete` and have a declared `startStateId` present in their
state list. Incomplete or ambiguous flows, flows without a valid start state, and
unmatched flows are inconclusive. Unreachable destinations and newly added or
removed destinations are not reported here; those belong to the existing
reachability checks (`journey-terminal-paths` and `journey-terminal-reachability`).
When parallel edges share the same endpoints, the minimum edge cost is kept.
Conditional edges count as possible routes. Edges with a missing endpoint are
ignored.

Minimum action counts are computed with a bounded 0-1 breadth-first search over
sorted outgoing edges. Each reachable state is settled at most once, so zero-cost
cycles terminate without looping and traversal does not enumerate paths. When a
retained successful destination's minimum action count increases, the finding
records `previousActionCount`, `headActionCount`, and one deterministic shortest
`pathWitness` from `startStateId` to `destinationStateId` in the head flow.

Inputs are normalized records: at most 1,000 flows, 10,000 states, and 20,000 edges
per revision; IDs are bounded ASCII identifiers. Invalid records—including unknown
edge trigger classifications—throw `invalid normalized input`. The helper is internal
to `@ctr/evidence` and has no I/O, package export, or runtime wiring changes. Its
`model_inferred` evidence level describes only the comparison of caller-supplied
graphs. This analysis does not execute a browser journey, observe runtime traffic,
measure completion rates, or make claims about UX quality.
