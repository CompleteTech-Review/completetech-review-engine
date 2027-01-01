# Renamed repository transfer cycle

`packages/db/test/renamed-repository-transfer-cycle.test.ts` uses the owned
installation lifecycle PostgreSQL fixture and its restricted lifecycle-control
logins. It seeds repository `301` in the original tenant under
`installation-org/before-transfer`, alongside unrelated control repository `302`.
An authoritative observation for the original installation removes `301`; the
old tenant retains `302`.

The receiving tenant then applies an explicit observation for its separately
provisioned installation. It sees the same numeric repository ID `301` as
`return-org/during-transfer`, alongside unrelated control repository `303`.
The original installation later receives an explicit current scope observation
that adds `301` back as `installation-org/returned-renamed`, retaining `302`.
Repository names never select a tenant or grant installation access: each
transition is driven by the scoped installation's complete observation.

Tenant database readback checks repository ID, full name and installation ID in
both scopes after the transfer and return. The test also checks the immutable
receipt attribution for the original removal. It re-delivers that first transfer
after the return using its original delivery ID and observation. The lifecycle
store returns the original revision as `replayed`; the restored binding, receipt
count and revision remain unchanged.

Run this owned PostgreSQL test with the established opt-in:

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/renamed-repository-transfer-cycle.test.ts --maxWorkers=1
```

This verifies database reconciliation and replay behavior using seeded events.
It does not establish automatic or live webhook delivery, production control-role
provisioning, or cancellation of work that started before a removal.
