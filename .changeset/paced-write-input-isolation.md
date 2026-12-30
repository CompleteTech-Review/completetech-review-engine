---
'@ctr/planner': patch
---

Capture and validate a detached snapshot of `binding`, `plan`, and prior `evidence` in `driveProjectPartialWriteReceipt` before invoking any port, and isolate persisted events, write arguments, readback observations, and returned evidence across asynchronous waits.
