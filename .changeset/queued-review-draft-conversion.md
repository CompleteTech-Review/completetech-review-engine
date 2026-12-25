---
'@ctr/db': minor
'@ctr/github-app': minor
'@ctr/worker': patch
---

Cancel outstanding local review workflows when the Review App confirms a draft conversion. Verify each Temporal execution before cancellation, retain cancellation intent across retries, and wait for reconciliation before reporting a same-head replay.
