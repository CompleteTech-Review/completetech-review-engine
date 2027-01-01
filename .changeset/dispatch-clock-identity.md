---
'@ctr/worker': patch
---

Pin the validated workflow graph, node ID, digest, and completion ledger before sampling the start clock in `dispatchWorkflowNodeWithObservation` so observations always match the dispatched node.
