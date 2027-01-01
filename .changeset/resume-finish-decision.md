---
'@ctr/worker': patch
---

Forward optional `WorkflowFinishInput` through `resumePinnedWorkflowNode` with pre-lookup capture and drift detection so resumed finish nodes match direct dispatch.
