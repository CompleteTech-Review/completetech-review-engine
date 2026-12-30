# Delivery attempt identities

`decideDeliveryRedrive` rejects attempt IDs and unresolved request IDs with
surrounding whitespace. Identities are compared exactly and are never silently
trimmed. This prevents one delivery history from treating padded spellings as
separate attempts or as unrelated unresolved requests. Exact repeated attempt
records remain idempotent, and conflicting records with the same exact ID remain
invalid.

`sweepDeliveries` treats malformed history as unavailable work for that delivery.
It does not send a redelivery or emit an alert from that history, and continues
processing other deliveries in the snapshot.

Storage, history completeness, retry timing and alert delivery policies are
unchanged. Verification is offline and covers the pure policy and the sweep with
injected evidence and callbacks. No live GitHub API, durable store, scheduler or
alert transport was exercised; their behavior remains to be verified by the
integrating owner in an environment with those services.
