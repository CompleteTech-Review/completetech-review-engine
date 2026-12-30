---
'@ctr/worker': minor
---

Add `createArbitratorHandler` to adapt the existing `arbitrateOfflineFinding` policy export for `dispatchWorkflowNode`, with explicit direct-predecessor source mapping, configured arbitrator identity and run-head binding, bounded error messages that do not expose raw model output, and preserved unresolved human review state.
