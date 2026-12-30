---
'@ctr/worker': patch
---

Snapshot `dispatchWorkflowBranch` inputs at entry so concurrent mutations to the caller's request object cannot shift digest, event, signal or dispatch callbacks across asynchronous child completions.
