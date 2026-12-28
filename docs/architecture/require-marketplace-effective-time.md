# Required Marketplace effective times

The offline Marketplace entitlement projector requires an explicit safe integer
`effectiveAt` in epoch milliseconds for a fresh purchase, change, cancellation or
pending change. Missing, undefined, fractional, non-finite and unsafe values are
rejected before an operation is proposed. Safe integer bounds are accepted, subject
to the existing pending-change requirement that the time be later than the current
entitlement's start. Pending-change cancellation instead requires a matching change
ID and does not require a time.

Identity validation still precedes replay detection. An already applied delivery
returns a replay without an operation even if its effective time is missing or
invalid. This assumes the caller's applied-delivery snapshot is trustworthy. The
projector remains a pure proposal: upstream must verify authenticity and
subscription attribution, and a future writer must atomically deduplicate and
apply against a valid snapshot. This does not implement webhook handling, live
Marketplace verification, persistence, or reconciliation; those integrations and
their live verification remain open to the responsible owners.
