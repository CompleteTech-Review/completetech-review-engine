---
'@ctr/worker': patch
---

Add opt-in stage observations to `runWorkflowSerialReplay` by reusing `dispatchWorkflowNodeWithObservation` with the pinned run identity and an injected clock.
Return observations in execution order for the current invocation with dispatch status kept distinct from checkpoint persistence outcomes.
Preserve the default result shape when `observe` is omitted.
