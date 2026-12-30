# Delivery alert handoff

The sweep accepts an optional `notifyAlert` callback and the schedule forwards it.
For each distinct `(app, deliveryId)` observed in a sweep, the existing redrive
policy decides whether the confirmed attempt history meets the alert threshold.
When it does, the callback receives only the app, delivery ID and deduplicated
confirmed failure count. Observation duplicates do not cause duplicate calls in
one sweep, and the two apps remain separate identities even when their numeric IDs
match. Missing or invalid history cannot produce an alert. An unresolved request
still follows the redrive policy's alert flag when the confirmed failure threshold
is met; it remains unavailable for retry.

`alertConditions` counts qualifying identities independently of callback success.
A rejected callback is swallowed so redrive and later deliveries continue. The
optional callback is invoked again on a later sweep while the condition remains
true; this handoff has no durable notification deduplication. Consumers that need
cross-sweep suppression or reliable delivery must provide their own durable
idempotency and retry behavior. No external notification service is connected, and
production scheduling remains disconnected.
