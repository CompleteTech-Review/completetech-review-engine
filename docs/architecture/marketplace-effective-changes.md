# Marketplace effective change projection

`projectMarketplaceEntitlementChange` accepts an already verified, normalized
observation and a caller-supplied subscription snapshot. Stable subscription and
delivery identities are required; a different subscription is rejected. The
caller supplies explicit epoch-millisecond effective times and an explicit mapping
from Marketplace plan identifiers to internal plan identifiers. Missing mappings
fail rather than selecting a default. No real catalog values are defined here.

A purchase or change proposes setting the mapped plan at its effective time; a
cancellation proposes ending the entitlement at its effective time. A pending
change proposes a future plan at its boundary while retaining the current plan
from its original start until that boundary. Intervals are half-open. The caller
supplies a stable change identity; a cancellation of a pending change proposes
removing only the matching schedule. An absent or different schedule is rejected.
A second pending change requires reconciliation first.

An already applied delivery returns a replay with no operation. This calculation
is pure: delivery IDs supplied by the caller are only a snapshot, not a durable
idempotency guarantee. A future writer must atomically check the delivery identity,
validate the subscription and snapshot have not changed, apply the proposal and
record the delivery. It must handle concurrent and out-of-order events and detect
conflicting reuse of delivery identities. A verified observation and trustworthy
schedule identity must be established upstream; the projection does not verify
signatures or infer identities or times from raw webhooks.

No routing, storage, Marketplace API calls, customer display, deletion policy or
live integration is implemented here. An entitlement ending does not prescribe
customer data deletion. The existing core entitlement selector already provides
half-open effective-dated reads; this projection does not write those intervals.
