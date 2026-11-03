---
'@ctr/db': minor
---

Add the Postgres migration runner and the tenancy schema: tenants, organizations,
repositories, installations, members, roles and member roles. Composite foreign keys
enforce tenant consistency, and the runner records checksums so an applied migration
cannot change silently.
