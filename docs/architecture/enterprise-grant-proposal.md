# Enterprise grant proposal

Import `proposeEnterpriseGrant`, `EnterpriseGrantRequest` and `EnterpriseGrantProposal`
from `@ctr/core`. The helper is an offline calculation that accepts a trusted upstream
billing administrator decision, explicitly scoped to the requested tenant and actor.
It requires an allow decision, `invoice` billing mode, nonblank actor and approval
reference, tenant and entitlement key, and explicit named nonnegative safe integer
limits. No commercial limits or role policies are chosen here. Approval and identity
verification are the caller's responsibility; a caller must never turn an untrusted
request into a trusted decision or billing mode.

The caller supplies a clock instant and bounded epoch-millisecond start and expiry.
The expiry must be later than both the start and the supplied current time; an already
started grant is permitted. The returned entitlement uses the selector's half-open
interval, and the accompanying audit proposal records the same scope, limits, dates,
actor and approval reference. Existing intervals for the same tenant and key are
validated and must not overlap the proposed interval; adjacent renewals are allowed.
Other scopes do not affect the result. The caller must supply a complete authoritative
snapshot, including future and open-ended intervals.

Neither proposal is persisted or grants access. A snapshot cannot prevent concurrent
proposals from overlapping: a future authorized writer must recheck the authoritative
mode, decision, approval, clock and intervals and atomically persist the grant and audit
record, with database-enforced overlap protection and appropriate tenant isolation.
Handling retries, durable audit storage, approval verification, invoice bookkeeping,
revocation and live integration remain separate work. The existing selector already
supports half-open reads, but this proposal alone does not satisfy production grant
authorization or auditing.
