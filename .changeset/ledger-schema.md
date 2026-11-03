---
'@ctr/db': minor
---

Add the usage ledger: per-tenant review-unit and monetary balances, admission
reservations with a safety reserve, append-only invocation usage events
(enforced by triggers), and settlement that deducts actual usage and records
unused releases. Reservation identity and terms are frozen after admission and
the only permitted update is the closure reserved → settled/released/expired,
usage events and settlements reject UPDATE/DELETE/TRUNCATE, settlements must
state the ledger account's currency, and usage beyond a reservation settles at
the reserved cap with the excess recorded as overage.
