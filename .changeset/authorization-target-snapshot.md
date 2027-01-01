---
'@ctr/api': patch
---

Snapshot and validate the protected action, target tenant, scope, and optional head SHA once into an immutable object before awaiting the authorization resolver, so concurrent mutation of the caller-owned target cannot alter the grant check or audit record.
