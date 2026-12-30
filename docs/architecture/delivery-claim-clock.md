# Delivery claim clock ownership

`createClaimAndRedrive` accepts the existing fixed `now` value for one-shot
callers and an optional `clock` function for callbacks that live across
`startDeliverySchedule` ticks. When supplied, the clock is read once inside the
delivery lock, after authoritative history has been read. Backoff eligibility
therefore uses the current time at the point the claim is serialized, including
time spent waiting to acquire the lock. Clock failures fail closed: the claim
returns unavailable without recording a request or dispatching it.

The schedule owns its tick clock and passes tick time to the sweep. A reused
claim callback owns its injected clock independently; callers that reuse the
callback should supply that clock so a prior tick's timestamp is not reused.
The delay policy and its bounds, scheduling cadence, storage contract, and
GitHub transport are unchanged.

The focused worker test verifies a shared callback before and at the eligibility
boundary, delayed lock acquisition, record-before-dispatch ordering, unresolved
request suppression, and clock failure. It does not verify production storage,
cross-process durability, GitHub REST behavior, or live scheduling.
