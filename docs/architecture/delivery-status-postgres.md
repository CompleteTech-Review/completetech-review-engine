# PostgreSQL delivery status writer

Refs #294 (`CTR-E04-F03-T01`).

The worker already lists Review and Planner deliveries independently and
[binds each observation](delivery-reconciliation-binding.md) through an injected
resolver. `createDeliveryStatusWriter(database, mapStatus)` in `@ctr/db` implements
the bridge's `record(entry): Promise<void>` port structurally. The caller supplies
an [openTenantDatabase](tenant-database.md) instance and owns its lifetime.

## Trusted inputs

The caller must authorize the tenant and resolve the exact ingress delivery
before calling the writer. A REST number alone establishes neither. The writer
reads the seven fields once, drops extras and validates them before checkout.
It requires a lowercase tenant UUID, `review` or `planner`, a positive safe integer
observation ID, an integer status code from 0 through 599 and a boolean redelivery
flag. The ingress ID and delivery time must be nonempty, trimmed strings that
round-trip through PostgreSQL. The writer preserves the original spelling.

The required synchronous `mapStatus` receives a copy of this projection. It must
return `pending`, `reconciled`, `missing` or `failed`. No HTTP mapping is implicit.
A throw or invalid result stops the write before the transaction starts.

## Persistence and retries

The checked transaction binds the tenant under forced row-level security.
The existing foreign key requires a matching webhook delivery for that tenant,
app and ingress ID. The writer never creates ingress rows. It supplies
`delivery-status:v1:<app>:<observationId>` as an explicit key, unique within the
tenant. The JSONB `details` object contains only `observationId`, `deliveredAt`,
`statusCode` and `redelivery`.

After an uncertain commit, retry the same record with the same mapping.
`ON CONFLICT DO NOTHING` leaves the winner untouched. A separate read in the
same READ COMMITTED transaction can see a concurrent commit. It requires the
same tenant, key, app, ingress ID, original creation status, explicit key
provenance and exact JSONB facts. The current status may have advanced.
A mismatch or missing proof, including unknown legacy provenance, rejects the
call. The writer issues no updates. Replay protection lasts while the row is
retained.

## Verification and limits

Run the focused tests with

```sh
pnpm --filter @ctr/db test test/delivery-status-writer.test.ts test/delivery-status-writer.pg.test.ts --maxWorkers=1
```

Validation runs unconditionally. The PostgreSQL cases require the repository's
disposable PostgreSQL 16 harness with `CTR_FIXTURE_TESTS=1` and the configured
binary directory. Only the fixture provisions a role with schema usage and
`SELECT, INSERT` on reconciliations. It simulates a lost acknowledgement by
throwing after a committed transaction.

No production registration, grants or schema change ships here. The integration
owner still needs to verify both live GitHub App identities and access, supply
a trusted resolver and status policy, and arrange restricted provisioning and
runtime wiring. Scheduling, redelivery and alerts remain separate. To roll back,
remove this unused export and implementation. No data migration is required.
