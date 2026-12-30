# Marketplace drift read binding

`marketplaceDriftReport` captures the validated run ID and both reader references synchronously at entry, before the first page read can suspend. Later mutation or replacement of the caller's options object cannot change which marketplace or local inventory is read, nor change the run ID used for proposal identities. Independent concurrent calls keep their own identities and readers. Proposal IDs retain the `marketplace-drift-v1` namespace, run ID and subscription ID format.

The report still requires each reader to complete its bounded pagination. A failed, malformed or missing later page makes that source unavailable and suppresses every proposal; a partial inventory never implies a missing or unexpected subscription. Conflicting tenant or billing-account attribution remains an ambiguous, subscription-scoped alert without quarantine.

Binding references does not make the upstream inventories transactional. The caller and its sources must still provide consistent snapshots across pages, and must use a new run ID when comparing changed snapshots. This offline report cannot establish snapshot isolation or authenticity, and it performs no scheduling, alert dispatch or quarantine writes.
