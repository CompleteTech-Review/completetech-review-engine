---
'@ctr/worker': patch
---

Forward the opt-in `finish` input through `createModelNodeDispatcher` to `dispatchWorkflowNode`, reusing the existing built-in finish derivation while preserving ordinary `handlers.finish` dispatch when `finish` is omitted.
