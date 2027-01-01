---
'@ctr/core': patch
---

Capture observation batches once in direct `replayHumanWorkflowGate` calls using a shared internal helper so gate start, ordering checks, and deadline transitions read consistent values.
