# JourneyWise terminal reachability

`compareJourneyTerminalReachability` compares caller-normalized journey flow graphs
from two revisions. It reports head strongly connected components that are
reachable from the explicit start, cannot reach any declared terminal state, and
contain at least one state that was not already stranded in the matching previous
flow. Each finding lists the component's sorted state identities and one closed,
deterministic cycle witness. Flow IDs and state IDs are stable identities.

Both flows must be complete and have a valid explicit start state. Incomplete and
ambiguous flows, missing matching journeys, and flows without a declared start are
inconclusive. Both `success` and `excluded` states are terminals for this analysis:
the question is whether a route reaches any declared terminal, not whether that
terminal is successful. Conditional edges count as possible routes. Edges with a
missing endpoint are ignored. Self-loops are cyclic components and receive a
two-entry witness; the analysis uses bounded graph traversals and does not enumerate
paths. A retry loop with an exit to any declared terminal is therefore not a trap.

Inputs are normalized records: at most 1,000 flows, 10,000 states and 20,000 edges
per revision; IDs are bounded ASCII identifiers. Invalid records throw
`invalid normalized input`. The helper is internal to `@ctr/evidence` and has no
I/O. Its `model_inferred` evidence level describes only the comparison of
caller-supplied graphs. The caller must authenticate and bind both graphs to their
revisions. This analysis does not execute a browser journey, infer probabilities,
collect analytics, or establish whether a declared terminal represents business
success.
