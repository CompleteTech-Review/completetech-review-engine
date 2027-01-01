# JourneyWise terminal outcome drift

`compareJourneyTerminalOutcomeDrift` compares caller-normalized journey graphs
from two revisions. It reports a retained action when its action ID remains bound
to the same state in the matching flow, that state could reach a caller-labeled
success terminal before, and it can reach failure terminals but no success
terminal in the head graph. Flow and action identities are compared within their
own flow, so shared names in separate flows do not collide.

Only complete flows with an explicit declared start state are conclusive. Success
and failure are explicit state outcome labels; missing labels are not inferred.
Conditional edges count as possible routes, and dangling edges are ignored. A
cycle with an exit is traversed normally. If the action can reach no terminal in
the head, this comparator does not call it an outcome regression; terminal-free
loops remain the concern of terminal reachability analysis. A different terminal
state with the same success outcome preserves the route.

Inputs are bounded to 1,000 flows, 10,000 states, 20,000 edges and 10,000 actions
per revision. IDs are bounded ASCII identifiers, and duplicate flow IDs, state
IDs within a flow or action IDs within a flow are invalid. The internal helper has
no I/O and uses bounded reverse graph traversal rather than path enumeration.
Its `model_inferred` evidence describes only caller-supplied normalized graphs;
callers own normalization, truthful completeness, terminal outcome labels and
revision binding. It does not collect analytics or execute UI code.
