# Delivery claim revalidation

`createClaimAndRedrive` adapts `sweepDeliveries` to injected storage and a recording
sender. The store must hold an atomic lock scoped by both App and delivery ID,
return complete authoritative history while that lock is held, and durably append
the request identity before releasing the claim. The adapter reruns
`decideDeliveryRedrive` against that fresh evidence using the configured clock and
delay bounds. Missing, invalid, successful, waiting, or already unresolved evidence
cannot produce a send.

Only a retry decision records a new unresolved identity. The lock serializes two
claimants, so the later claimant observes the unresolved request and cannot send.
The sender's acknowledgment means only that submission was acknowledged; it does
not confirm the delivery outcome. An explicit unavailable result, timeout, or lost
acknowledgment leaves the identity unresolved, preventing an unsafe repeat until
authoritative evidence settles it. The adapter returns `accepted` only for an
acknowledged submission.

Offline tests use one in-memory atomic store and a recording sender. They cover two
concurrent sweeps, fresh success evidence arriving after initial selection, request
recording before send, ambiguous acknowledgment, and equal delivery IDs on separate
Apps. This verifies adapter behavior under the stated storage contract. It does not
verify a production database implementation, cross-process durability, GitHub REST
redelivery, database provisioning, alert routing, operating retry defaults, or live
behavior. Those integrations and their authorization remain open.
