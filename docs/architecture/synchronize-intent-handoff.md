# Synchronize intent handoff

`SynchronizeRecoveryCoordinator` atomically records a released state and its
stable run intent. `SynchronizeIntentHandoff` is an opt-in consumer of those
intents; the worker does not register or start it automatically.

The consumer lists persisted intents, then checks each one in a storage
transaction scoped to its tenant, repository, and pull request. In that same
serialized snapshot, storage must return the keyed persisted intent and the
current state. Handoff proceeds only when the key is derived from the exact
intent observation, the stored intent has that observation, and the current
state is released for the same observation. A newer observation or a scope/key
mismatch is stale and is never sent for admission.

Admission receives the observation and the stable intent key as an idempotency
key. It returns `admitted` for fresh acceptance and `reused` when that key was
already accepted. The consumer does not mark an intent consumed: if admission
accepts work and its acknowledgment is lost, a later drain can submit the same
key and receive confirmed reuse. Admission must therefore retain idempotency
results for as long as the intent can be recovered.

The storage and admission implementations are injected ports. This module adds
no queue, schema, timer, or production worker registration. The transaction
fixture tests exercise duplicate drains, uncertain acknowledgment recovery,
supersession, scope isolation, and restart through the persisted intent.
