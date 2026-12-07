---
'@ctr/core': minor
'@ctr/db': minor
---

Add organization reservation-admission caps and a bounded runtime headroom observation
library. Daily/monthly accounting uses a separate immutable cap-window anchor: server admission
time for new rows and one conservative migration-time anchor for legacy rows;
concurrent admission shares the account lock and capped admission requires READ COMMITTED
(other isolation levels fail closed with SQLSTATE 55000). Observation does not reserve a paid effect
or enforce runtime dispatch. Explicit exhausted budget input produces incomplete core
decisions, while durable runtime/publication integration remains open under #469.
