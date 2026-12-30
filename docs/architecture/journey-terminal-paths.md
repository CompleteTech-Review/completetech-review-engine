# JourneyWise terminal paths

`compareJourneyTerminalPaths` compares caller-normalized journey flow graphs from
two revisions. It identifies head states reachable from the explicit start that
cannot reach any explicitly successful terminal, then reports only states that
were not already stranded in the matching previous flow. Flow IDs and state IDs
are stable identities; results include the head state's source reference when
provided and are sorted by flow and state ID.

Both the previous and head flow must be marked complete and have a valid start
state. Incomplete and ambiguous flows, missing matching journeys, and flows
without an explicit start are inconclusive. Only a state marked `success` counts
as a successful terminal. A state marked `excluded` (for example, cancellation)
does not. Conditional edges count as possible paths, so they can establish
reachability to success. Edges with a missing endpoint are ignored because they
cannot connect declared states. The helper uses bounded forward traversal from
the start and reverse traversal from successful terminals; it does not enumerate
paths.

Inputs are normalized records: at most 1,000 flows, 10,000 states and 20,000
edges per revision; IDs are bounded ASCII identifiers and optional source
references have a relative path and positive line. Invalid records throw
`invalid normalized input`. The helper is internal to `@ctr/evidence` and has no
I/O. Its `model_inferred` evidence level describes only the comparison of
caller-supplied graphs. The caller must authenticate and bind both graphs and
their source locations to revisions. No browser journey is executed, and the
helper does not infer whether any terminal represents business success.
