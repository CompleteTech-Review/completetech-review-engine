# Enterprise grant commit

`commitEnterpriseGrant` wraps the offline `proposeEnterpriseGrant` helper in an injected
local storage transaction. It is a core-level contract, not a database adapter. The
storage implementation serializes transactions for a tenant; inside that boundary it
supplies the authoritative tenant, billing mode, approval, current administrator
decision and the complete entitlement interval set. The operation samples its injected
clock inside the transaction, delegates interval and limit validation to the proposal
helper, then commits the grant, matching audit proposal and request identity together.

The caller supplies a nonblank request identity. Storage retains the identity with a
canonical fingerprint of the grant claims and the committed result. An exact retry
returns the existing grant and audit even if the original acknowledgement was lost. A
retry with changed claims is rejected. Replays do not create another audit or grant.

The storage contract is essential: its transaction must hold a tenant serialization
boundary through authoritative reads and paired commit, and commit must be all-or-none.
A production adapter still needs database-backed locking or equivalent overlap
constraints, durable audit guarantees, tenant isolation and integration verification.
The operation does not define administrator roles, commercial limits or policy, invoice
bookkeeping, or actual entitlement activation. It does not choose the production
persistence mechanism.
