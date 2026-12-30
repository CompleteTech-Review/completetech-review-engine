# Incremental planning and result history replay

`planIncrementalReview` accepts a complete change list, the complete agent set
with each agent's exact repository relative scope paths, and the complete finding
set for each commit transition. The caller supplies these scopes on every plan;
the planner does not discover, infer, or persist them. A rename contributes both
its current and previous path, so agents scoped to either side are selected once.
Open findings are queued for verification at that plan's head, and closed
findings are omitted.

`projectResultHistory` receives an accumulated result list and the current head
for each projection. It keeps older head records visible and marks them stale.
Only results at the supplied current head contribute to the conclusion, so a
clean result for an older head cannot satisfy missing required work. A current
blocker can be followed by a clean result on a later head without rewriting the
earlier projection. Results arriving late for an older head remain stale and do
not alter current required work or earlier returned projections.

The replay test uses three synthetic heads to exercise a rename across two
agent scopes, an unaffected scope, open and closed findings, a blocker followed
by clean current results, and a late stale result. Planning and projection are
offline calculations: callers still provide trusted complete inputs and own
execution, durable history, finding lifecycle, and publication-time head checks.
