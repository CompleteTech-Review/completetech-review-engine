# JourneyWise cancellation path loss

`compareJourneyCancelPathLoss` compares caller-normalized journey flow graphs
from two revisions. For each caller-designated cancellable state and allowed
destination present in both complete inventories, it reports when the state and
destination were reachable in the previous flow, remain reachable in the head
flow, every head path between them crosses an edge explicitly classified as a
commit action, and at least one such commit-crossing path remains. The result
keeps flow, cancellable state and destination identities separate, includes
available state and commit-action source locations, and uses `model_inferred`
evidence.

Incomplete or ambiguous flows, missing matching flow/state/destination entries,
and missing or invalid starts are inconclusive. Conditional edges count as
possible paths. Dangling edges are ignored. The analysis uses bounded graph
traversals and does not enumerate paths. Removed exits are not reported because
there is no positive evidence of a remaining commit route. A reversible detour,
cycle, or second exit does not create a finding when any route to that same
destination avoids commit actions.

The caller supplies `cancellations` as state IDs and their allowed destination
state IDs for each revision, and supplies an optional action classification on
each edge. Only `action: 'commit'` is treated as a commit boundary; omitted,
`non_commit` and `unknown` classifications are treated as paths that do not
cross an explicitly marked commit. This is an assumption about normalized
input, not an inferred property of UI behavior. Callers must authenticate and
bind graph data, classifications, and source locations to revisions. The helper
does not use a browser, analytics service, or user-intent inference.

Inputs are limited to 1,000 flows, 10,000 states and 20,000 edges per revision.
IDs are bounded ASCII identifiers, and optional source references require a
safe relative path and positive line. Invalid records throw
`invalid normalized input`. The helper is internal to `@ctr/evidence` and has
no I/O.
