# Payment failure grace calculation

`calculatePaymentGrace` is an offline preview in the core source module. The caller
supplies a verified failure episode's stable identity and original failure time, the
billing account, a non-negative grace duration in milliseconds, the prior access
state, an explicit current time, and previously recorded notification keys. Times
are safe integer epoch milliseconds. Invalid values, a future failure or recovery,
expiry overflow, and recovery at or before the failure are rejected. The caller is
responsible for verification, attribution, and ensuring that the episode identity,
original time, and policy duration remain consistent across replays. A changed
policy duration changes the calculation; this module stores no policy snapshot.

The grace interval is half-open: access remains at its prior level before expiry;
at expiry, full access becomes read-only. Previously read-only or absent access is
never elevated. History is represented as read-only throughout. A subsequent
verified recovery observation reports `recovered` and leaves prior access unchanged;
restoring access requires a separate authoritative decision. No observation is
inferred from a retry, the passage of time, or an unverified payment claim.

An unresolved episode produces a billing-owner notification intent unless its key
is already recorded. The key is the JSON encoding of the account and episode IDs,
so identities with delimiters do not collide. Recovery suppresses a new intent.
The calculation neither sends messages nor persists anything. The transactional
adapter and its queue contract are documented in
[`grace-notification-outbox.md`](grace-notification-outbox.md). Enqueueing and
notification delivery are separate; there is no subscription creation, runtime access
enforcement or delivery authorization here.

The existing payment-event projection and replay checks are separate; their verified
ingestion path is not operational under the current database policy, as described in
[payment events](payment-events.md). No live payment, notification, or end-to-end
scenario is demonstrated. The owner must choose policy duration and arrange verified
observations, durable intent handling, enforcement, and integration before claiming
operational billing-owner notification or retained history.
