---
'@ctr/api': patch
'@ctr/db': minor
---

Return retained processing status for a matching payment event. A duplicate Stripe delivery is acknowledged only for a processed or ignored event.

Require new payment events to start in the received state with zero attempts and a database receipt time. Keep the retention check and rollback in one statement.
