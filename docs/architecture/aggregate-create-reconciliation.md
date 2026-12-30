# Aggregate check create reconciliation

`reconcileAggregateCheckCreation` handles the `create_uncertain` state outside
`createAggregateCheckLifecycle`. A caller supplies a complete inventory of
app-owned `CheckRunRecord` values already authorized and scoped to the target
repository and head. The helper performs no network discovery and does not write.

It returns a detached `{ id, status: 'queued' }` descriptor only when exactly one
record has the run's external ID, the `CompleteTech Review` name, the target head,
the expected dashboard run URL, queued status, and a null conclusion. An incomplete
inventory, no candidate, duplicate external IDs, identity mismatch, wrong dashboard
URL, or a record that has advanced leaves creation unresolved. The caller can pass a
returned descriptor as `existing` to a fresh lifecycle and continue with `start()`.

`packages/review/test/aggregate-create-reconciliation.test.ts` simulates GitHub
accepting queue creation while the response is lost, then verifies that a fresh
lifecycle starts and completes that same check without another create. It also
covers incomplete inventories, duplicate candidates, conflicting identity, wrong
dashboard origins, and advanced records.

The caller remains responsible for obtaining and authorizing the complete
repository and head scoped inventory. This helper does not retry, discover records,
rename checks, provide durable coordination, or establish live GitHub behavior.
