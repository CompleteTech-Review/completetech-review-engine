---
'@ctr/planner': patch
---

Validate the computed spacing deadline in `driveProjectPartialWriteReceipt` before calling `clock.waitUntil`, preventing overflowing `previousStart + minimumWriteIntervalMs` values from reaching the wait port while keeping the later valid deadline and preserving successful readbacks.
