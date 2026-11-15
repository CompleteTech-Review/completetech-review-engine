---
'@ctr/db': minor
'@ctr/model-registry': minor
---

Add immutable tenant-scoped model registry versions, separate enablement and health
state, and an operator runtime that checks exact approved selections before invoking
an adapter. Non-mock activation requires an owner-provisioned, current review that
matches the connection version, provider identity and trusted contract digest;
review mutation remains outside the registry operator. Add an optional Anthropic
composition with lazy, fixed-reference mounted-credential resolution and an explicit
capability probe that records health only after its complete bounded profile.
Source support, mock results and loopback protocols do not establish actual provider
approval, live conformance, scheduled health probing or production deployment
acceptance.
