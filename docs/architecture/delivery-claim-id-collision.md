# Delivery claim request identity collisions

`createClaimAndRedrive` validates a generated request identity while holding the
atomic lock for its `(App, deliveryId)`. The identity must be a nonempty,
unpadded token without whitespace, and it must not already appear in that
delivery's confirmed attempts or unresolved request IDs. An invalid or reused
identity returns unavailable without recording a claim or dispatching a send.

This prevents a generated identity from matching an earlier confirmed attempt
and accidentally settling an ambiguous request through identity equality. Fresh
identities are still recorded durably before dispatch; an unavailable send or
lost acknowledgment remains unresolved and suppresses a subsequent sweep. Checks
are scoped to the locked App and delivery. Backoff, thresholds, storage and REST
activation are unchanged.

The focused offline test uses an injected generator, store and sender to cover
settled identity collisions, malformed values, fresh claims, lost acknowledgment
followed by a sweep, and equal delivery IDs with app-specific history. It does
not verify a production store, cross-process durability, or GitHub REST behavior.
