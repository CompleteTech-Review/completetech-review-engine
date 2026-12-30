# Marketplace drift dispatch

`dispatchMarketplaceDrift` runs one scheduler tick through injected Marketplace and local inventory readers, plus injected quarantine and alert sinks. It delegates comparison to `marketplaceDriftReport`; incomplete inventories return `unavailable` and invoke no sink. A process-wide guard returns `busy` while any tick is active, so two local calls cannot overlap. The caller supplies a stable run ID when retrying the same logical tick and a new ID for a new snapshot.

Only complete reports are dispatched. A proposal with `quarantine: false` is never passed to the quarantine sink, which keeps ambiguous ownership tenant-free. Alert proposals are still delivered. Each effect ID is the SHA-256 digest of the versioned `marketplace-drift-effect-v1` namespace, proposal ID and effect kind. Quarantine and alert therefore have distinct identities, stable across retries of a tick, and bound to the proposal's run identity.

Sinks must persist effects idempotently by effect ID and reject a reused ID with a different payload. The dispatcher reports each failed effect in `partial_failure` and continues attempting the other effects. On retry, successful effects may be presented again; sink deduplication must return their recorded result without repeating the effect. This covers a successful quarantine followed by a failed alert, including process restarts. The local concurrency guard and partial result are not durable state and do not replace sink idempotency.

This module has no scheduler, external alert integration, subscription edit or account suspension. Callers must provide trusted, complete, consistently normalized readers and local sinks with durable replay handling. Scheduling approval and live Marketplace behavior remain unproven.
