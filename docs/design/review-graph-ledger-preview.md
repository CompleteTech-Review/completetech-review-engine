# Review graph ledger preview

The dashboard preview can project a validated workflow document and its pinned
completion ledger into the existing `Stage` view. It calls
`replayWorkflowGraph` before producing stages, so invalid documents, mismatched
pins, duplicate records, unknown nodes, and completions with unsuccessful
predecessors are rejected before the projection is returned.

Stage IDs and dependency IDs come directly from the document. A recorded
`succeeded` node appears as completed, a recorded `failed` node appears as
failed, and a descendant prevented by a failure appears as blocked. Nodes with
no terminal record have no status, including nodes the replay classifies as
ready or waiting. The preview therefore does not present readiness as evidence
that work is queued or running.

The offline rendering test uses the committed independent dual workflow example.
Its synthetic ledgers demonstrate fan-out, a single completed branch, a
successful join, and a failed branch that prevents the join and finish. These
fixtures test document and ledger replay plus rendering only. They do not
represent live GitHub heads, agent execution, timings, queue state, provider
results, or dashboard data.
