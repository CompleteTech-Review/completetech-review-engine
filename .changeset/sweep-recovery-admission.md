---
'@ctr/db': patch
'@ctr/worker': patch
---

Export `recoverOpenPullRequestHead()` from `@ctr/db` and add the offline `createSweepRecoveryEnqueue()` adapter connecting `createOpenPrSweep()` to head recovery with pull-request identity verification, shared-key concurrency tests, and documentation of the remaining durable handoff requirement.
