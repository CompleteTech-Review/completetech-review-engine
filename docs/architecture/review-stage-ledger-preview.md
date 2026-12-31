# Review stage ledger preview

The fictional review detail route projects its stage list from a pinned
`WorkflowDocument` and `WorkflowCompletionLedger` through the core
`replayWorkflowGraph` function. The replay is deterministic and performs no
workflow execution or I/O. Every document node remains in document order, with
its dependency IDs shown in the accessible ordered list.

Terminal ledger records render as completed or failed. Replay classifications
render as ready, waiting, or prevented. A stage renders as running only when a
supplemental observation names that stage and matches the document key, version,
and content digest, and replay classifies the stage as ready. Invalid documents,
pins, or histories produce an unavailable message and no projected stage list.

The page retains the current and reviewed head labels and stale warning. Agent
cards, findings, review-unit estimates, and actual-cost availability keep their
existing fixture semantics. The fixture is offline and fictional; connecting
the projection to an authorized production route and live ledger remains future
work.
