---
'@ctr/worker': patch
---

Isolate timer registration failures and snapshot pending rows in `SynchronizeRecoveryCoordinator.recover` so one failed callback cannot starve later pending pull requests.
