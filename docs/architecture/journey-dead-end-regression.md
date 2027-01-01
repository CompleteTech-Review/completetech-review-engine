# Journey dead-end regression

`compareJourneyDeadEndRegression` compares caller-normalized journey flow graphs
from two revisions. Each revision must provide a complete flow inventory; each
flow has an explicit entry state, a complete state inventory, a terminal
designation (`none`, `success`, or `excluded`) for every state, and edges with
source, action, and destination IDs.

A finding is a reachable head state designated `none` with no outgoing edge to a
declared state. States marked `success` or `excluded` are terminal and are not
dead ends. A newly reachable dead end that was unreachable in the previous flow
is `newly-connected-orphan`; a previously reachable nonterminal state that had
an action and lost its last usable action is `lost-last-action`. A dead end that
was already reachable and had no action is not reported again. Flow IDs scope
all state labels, so separate flows may use the same labels.

Each finding includes a shortest path from the entry as ordered edge records.
When paths have equal length, outgoing edges are considered by action and then
destination ID, making the selected path independent of input edge order. A
self-loop is an outgoing action. Cycles with an exit retain an outgoing action
and are not dead ends. Edges whose source or destination is absent from the
declared inventory are ignored for traversal and outdegree, matching the
normalized transition conventions; callers should treat such data as a limit
on the meaning of their completeness claim.

Inputs are bounded to 1,000 flows, 10,000 states, and 20,000 edge records per
revision. IDs are bounded ASCII identifiers. Invalid inputs throw
`invalid normalized input`; if any supplied flow is marked incomplete, the
result is inconclusive and contains no findings. A missing matching flow is
skipped because revisions do not establish a state correspondence for it.
Results are deterministic and capped at `model_inferred`. This helper only
compares supplied graph data: it does not inspect UI code, run a browser,
reproduce runtime behavior, execute tools, or verify that the inventories and
revision bindings are truthful. The caller owns normalization, completeness,
and revision provenance.
