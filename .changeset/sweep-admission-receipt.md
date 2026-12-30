---
'@ctr/worker': patch
---

Validate the captured admission receipt (`status` and non-empty, unpadded string `runId`) in `createSweepRecoveryEnqueue()` before reporting `'admitted'` or `'reused'`, preserving opaque identifiers and avoiding raw values in invalid-receipt errors.
