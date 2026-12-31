---
'@ctr/core': patch
---

Snapshot observation batches once (including `at`, `signal`, and `roleCheck` fields) into a dense array in `replayHumanWorkflowGateWithCheckpoint` and reject impossible restored checkpoint states (`pending` at or beyond `deadline`, `incomplete` before `deadline`).
