---
'@ctr/worker': patch
---

Add offline read-only commit readback helper to reconcile `acknowledgement_unknown` results from `commitWorkflowNodeCompletion` without invoking handlers, commits, or retries.
