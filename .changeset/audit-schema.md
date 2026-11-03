---
'@ctr/db': minor
---

Add the append-only audit event table with actor, action, scope, optional head SHA
and tenant/actor/time indexes. A trigger rejects every UPDATE and DELETE.
