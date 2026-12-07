---
'@ctr/api': minor
'@ctr/config': minor
'@ctr/db': minor
'@ctr/worker': minor
---

Add a verified Stripe webhook route (`Stripe-Signature` with timestamp tolerance and a
rotation secret), a payment event store with complete-claim replay checks and retained
deduplication keys, and an unscheduled Stripe subscription comparison library. Current
forced RLS refuses every write through the checked store, attributed or not, because no
tenant context is set; privileged credentials are rejected. The library records drift
without applying or repairing local billing state, and counts per-subscription sink
failures instead of aborting the run.
