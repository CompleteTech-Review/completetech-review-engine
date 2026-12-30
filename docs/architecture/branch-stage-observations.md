# Offline branch stage observations

`dispatchWorkflowBranch` can opt in to in-memory stage observations by receiving a
caller supplied run identity and clock. It passes both to
`dispatchWorkflowNodeWithObservation` for the branch and each child it actually
dispatches. The normal branch result shape is unchanged when the option is absent;
when enabled, `observations` contains only executed nodes, sorted by node ID.

The observation wrapper captures validated workflow and node identity before a
handler runs. It records the dispatch status separately from the branch's output
copy and checkpoint work, so an output-copy failure does not erase an observation.
Handler failures carry only their sanitized failed status. Unavailable handlers,
completed replay, children left waiting on outside dependencies, and work skipped
after cancellation produce no observation. Cancellation still prevents additional
children from starting and waits for already running children to settle. Branch
concurrency remains bounded by the configured maximum.

These observations are bounded metadata only: they contain run identity, workflow
pin, node identity and type, timestamps, and terminal status. They do not contain
handler output, exception text, or copy/checkpoint error text. This path adds no
export, storage, retry, or Temporal integration. See
[workflow stage observations](workflow-stage-observations.md) for the single-node
wrapper contract.
