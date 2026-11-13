---
'@ctr/db': minor
'@ctr/github-app': minor
'@ctr/publisher': minor
---

Connect persisted review execution to a tenant-bound terminal GitHub Check Run dispatcher.
Fenced send intent, app ownership, stale-head checks, exact readback and uncertainty
reconciliation prevent retries from blindly creating another check. A privileged
operator command exposes dispatch and abandonment; this does not publish GitHub reviews.

The operator removes its signal handlers even when database shutdown fails.
