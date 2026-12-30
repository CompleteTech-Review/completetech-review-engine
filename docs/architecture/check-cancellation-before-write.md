# Aggregate check cancellation before writes

`createAggregateCheckLifecycle` rejects a pre-cancelled queue, start or completion
before calling the check writer. For an update, it verifies the persisted check with
`get`, then checks cancellation again immediately before dispatch. This applies to
ordinary status updates and completion with annotations. Cancellation during the read
leaves the last confirmed lifecycle status and check ID intact, so the caller can
retry with a fresh signal and the same check identity and dashboard URL.

Once `create`, `update` or `appendAnnotations` has started, a writer error or
unverified response remains uncertain because the remote operation may have been
accepted. An annotation append that succeeds before cancellation also leaves the
completion uncertain; replay requires external reconciliation to avoid duplicate
annotations. The lifecycle has no durable send intent or cross-process coordination.

Coverage uses recording writers and deferred reads. It proves call ordering and local
state behavior offline only. It does not prove how live GitHub handles cancellation,
network races, rate limits, or accepted writes, and it does not exercise a real
installation or dashboard.
