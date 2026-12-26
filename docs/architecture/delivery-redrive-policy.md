# Delivery redrive policy

`decideDeliveryRedrive` is a pure decision for one `(app, deliveryId)`. The caller
supplies the current time, base delay and cap in nonnegative integer milliseconds,
and complete authoritative attempt evidence for that delivery. Attempt IDs must be
stable and unique within that scope. Each confirmed attempt has a completion time
and failed or succeeded outcome; identical replayed records count once, while
conflicting records are rejected. The original failed delivery counts as an attempt.
The caller must establish the relationship between these records and the selected
app delivery; the observations API alone does not provide that relationship or a
complete attempt history.

After N distinct failures, the next eligible time is the latest failure completion
plus `min(cap, base * 2^(N-1))`. Eligibility includes the exact threshold. Three
or more failures set `alert` to true; this is a persistent condition, not a
notification or an exactly-once alert. Any confirmed success ends scheduling.
The decision carries the app and delivery ID, and makes no network calls.
Invalid, conflicting, future or unsafe numeric evidence is rejected.

Every request that may have been sent must be represented in
`unresolvedRequestIds`, using the same identity as any resulting confirmed attempt.
A matching confirmed outcome settles it. Otherwise it blocks retry indefinitely,
even after the delay. The caller may remove an unresolved request only with
authoritative evidence it was not sent or otherwise safely settled; a timeout,
lost reply or missing listing entry is not such evidence. The caller must keep
this evidence durable and complete, serialize or atomically claim decisions per
app and delivery, and record a request before dispatch: a pure decision is not a
lock and simultaneous callers can both see retry eligibility. Delivery of alerts
also needs durable deduplication and a separate integration.

The bounded delivery listing is not proof of completeness. This policy does not
provide an authorized store, REST redelivery, scheduling, alert transport, or live
verification. Those integrations and operating parameters require separate work.
Rollback is to remove the unused policy and any caller.
