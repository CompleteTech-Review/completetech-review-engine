---
'@ctr/db': minor
'@ctr/model-registry': minor
---

Add immutable tenant-scoped model registry versions, separate enablement and health
state, and an operator runtime that checks exact approved selections before invoking
an adapter. Non-mock activation requires an owner-provisioned, current review that
matches the connection version, provider identity and trusted contract digest;
review mutation remains outside the registry operator. The supported mock path
does not establish live provider approval, scheduled health probing or production
deployment acceptance.
