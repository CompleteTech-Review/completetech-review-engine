# JourneyWise recovery paths

`compareJourneyRecoveryPaths` compares caller-normalized journey graphs across
two revisions. An error state is identified by the caller and declares explicit
`retry` or `return` destination state IDs. The helper reports a previously
reachable destination when its declaration is removed or its state is no longer
reachable from that error state in the head graph. Each destination is checked
independently of reachability to a successful terminal, so another success route
does not conceal a lost recovery action. Cycles and indirect routes are handled
by bounded graph traversal.

Unconditional edges establish definite reachability; conditional edges establish
possible reachability. Losing an unconditional route is reported as `definite`
when no route remains, while losing only conditional routes is reported as
`possible`. Conditional edges still count as possible in the head, so a remaining
conditional route prevents a loss finding. The error state must be reachable from
the explicit start in both complete flow snapshots. Incomplete or ambiguous
flows, missing matching flows, inaccessible error states and absent graph sections
are inconclusive and produce no finding. Dangling edges cannot establish a route.
Repeated state IDs are scoped to their flow IDs.

Inputs are bounded to 1,000 flows, 10,000 states, 20,000 edges and 10,000
destinations per revision. IDs use bounded ASCII identifiers; optional sources
must have a safe relative path and positive line. Duplicate flow/state IDs and
duplicate destinations are invalid. Findings retain the head error state's source
when supplied and carry `model_inferred` evidence. The helper is internal, has no
I/O, does not infer UI intent from text, and does not run a browser. Callers own
graph normalization, completeness declarations, revision binding and source
attribution. This supported subset does not infer destinations or classify real
user outcomes.
