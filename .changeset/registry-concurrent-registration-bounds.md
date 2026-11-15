---
'@ctr/db': patch
'@ctr/model-registry': patch
---

Handle every unique arbiter for concurrent identical connection registrations while
retaining immutable payload and tenant checks. Bound message content before JSON
serialization and snapshot primitive message fields once before invocation.
