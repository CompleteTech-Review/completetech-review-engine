---
'@ctr/worker': patch
---

Reject zero local subscription quantities before reconciliation contacts the
payment processor or writes results. Report a zero quantity from the processor
as a mismatch against the positive local quantity.
