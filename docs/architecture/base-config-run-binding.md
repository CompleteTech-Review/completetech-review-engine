# Base configuration run binding

Migration 0046 is a schema prerequisite for #346 and #619; its original schema work was tracked by #1155 and integrated by #1157. Regression and operational clarification are tracked by #1158. Existing configuration snapshots keep their source branch, base commit and JSON document; their blob SHA, canonical text and digest are NULL. Existing review runs have no configuration reference. No historical Git provenance is inferred or backfilled. The existing unique (tenant, repository, branch, commit) key remains: a legacy row at that identity cannot be upgraded to recorded blob/canonical provenance in place, and a second row at that identity cannot be inserted. Consumers must handle this limitation explicitly; deleting a legacy row to evade retention is not an authorized upgrade strategy.

A new configuration row with recorded provenance carries the 40-character lowercase Git blob SHA, canonical JSON text, and lowercase SHA-256 hex digest of the text's UTF-8 bytes. The database checks the digest and that parsing the text as JSONB equals `document`; it does not verify Git blob content, remote acquisition, parser semantics, or canonicality. The future store must verify the Git blob using the pinned base reader, parse and validate the policy, and serialize the resulting JSON deterministically: UTF-8 JSON with no insignificant whitespace, recursively sorted object keys in Unicode code-unit order, JSON.stringify string escaping and number serialization, arrays in input order, and no non-JSON values, duplicate keys, or unsupported numeric values. Store exactly those bytes and their digest; `jsonb::text` is not this serialization. The writer must restrict inputs to values faithfully representable by both JavaScript JSON and PostgreSQL JSONB. A future version must explicitly version any change to this serialization. This schema cannot certify a writer's claim of canonical form. Names containing `verified` in the existing SQL constraints and error messages refer to those schema checks; they do not add remote verification.

A run may refer to one configuration snapshot with recorded provenance in the same tenant and repository. On initial binding the invoker must see both rows; the capture must carry its validated capture document and have a recorded base branch and base SHA exactly matching the configuration. `capture_base_ref` is retained separately from `capture_document` and its content hash: it is immutable admission metadata, not a hash-bound proof that a Git branch pointed to the supplied SHA. The trusted admission caller remains responsible for obtaining that relationship. A missing file must fail closed in the future consumer. A NULL reference remains valid for legacy runs and is not evidence of a configuration. Runtime fetching, freshness, decoding, authorization of remote data and policy evaluation are outside this migration.

Configuration rows carrying canonical provenance are immutable and undeletable from insertion; legacy rows cannot be promoted by update. Bound runs may change ordinary lifecycle fields but cannot change their identity, capture or binding, or be deleted. Both tables reject TRUNCATE, including for legacy-only data, because TRUNCATE bypasses row triggers and RLS. Existing capture guards and the review-run foreign key retain the capture; binding locks the configuration and capture rows FOR SHARE until transaction end, serializing against concurrent updates and deletes without an RLS-sensitive reference scan. This can block concurrent writers; a deadlock or serialization failure must be retried by the caller. Trigger functions run as invoker, add no grants and preserve RLS. Database owners or superusers able to disable triggers/alter schema remain outside the application invariant.

## Binding privileges

PostgreSQL 16 requires `SELECT` on every selected or filtered column and `UPDATE`
on at least one column of each table selected with `FOR SHARE`
([SELECT privileges](https://www.postgresql.org/docs/16/sql-select.html)). Merely
granting read access to the two provenance tables is insufficient. Removing
the row locks would remove their serialization against concurrent provenance
updates, so migration 0046 retains them.

For the narrow operation that binds an already-admitted run to an already-stored
configuration, the regression fixture provisions a non-owner, non-superuser,
non-`BYPASSRLS` role with schema `USAGE` and these grants:

| Relation                      | Selected columns                                                                                                      | Writable columns                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `review_runs`                 | `id`                                                                                                                  | `repository_config_snapshot_id`     |
| `repository_config_snapshots` | `id`, `repository_id`, `tenant_id`, `source_branch`, `source_sha`, `canonical_document`                               | `id`, solely to permit the row lock |
| `commit_snapshots`            | `id`, `repository_id`, `tenant_id`, `pull_request_id`, `head_sha`, `base_sha`, `capture_base_ref`, `capture_document` | `id`, solely to permit the row lock |

Set the trusted tenant context inside the same transaction. Existing RLS and
immutability triggers remain authoritative even with column-level update grants.
This is the privilege contract for this one binding statement, not a complete
runtime role: creation of snapshots/runs, admission checks and lifecycle writes
need their own reviewed grants. The separate broad-grant regression intentionally
allows mutation and truncation attempts so that a permission error cannot
masquerade as evidence that the retention triggers executed.

## Retention and tenant offboarding

Retained configurations, captures and bound runs can block deletion of their
referenced tenant, repository or pull request through foreign keys or retention
triggers. There is no owner-only purge path for this history in migration 0046;
the unrelated cleanup mechanism in migration 0028 does not grant one. The current
operational boundary is to revoke access while retaining the evidence. Physical
erasure must wait for the explicit retention/legal-hold decision tracked by #986
and a separately reviewed implementation that preserves required audit evidence.

Do not disable RLS or triggers, remove a binding, or drop history tables to make
offboarding or rollback succeed. A blocked deletion is an unresolved retention
workflow, not successful erasure. The owner must supply the retention period,
legal-hold exceptions, permitted purge authority and audit requirements; the
implementation then needs synthetic retention/erasure and cross-tenant tests
before any real operation is authorized.

## Migration lock and rollback order

The checked-in up migration explicitly holds `ACCESS EXCLUSIVE` locks on
`review_runs` and `repository_config_snapshots` for its whole transaction. It
creates `review_runs_config_snapshot_idx` without `CONCURRENTLY`; reads and writes
remain blocked by the explicit locks during the index build. Plan a measured
maintenance window and use a bounded lock wait in the migration session. An
online index rollout would require a separately reviewed migration strategy;
`CREATE INDEX CONCURRENTLY` cannot be substituted inside this transaction
([CREATE INDEX](https://www.postgresql.org/docs/16/sql-createindex.html)).

The up file also temporarily toggles FORCE RLS and restores it before commit.
Unlike the down-file retention scan, its additive DDL does not need an all-tenant
read. This historical toggle is not an application privilege requirement or an
instruction to disable enforcement during normal operation. The migration file
and its checksum remain unchanged by this test/documentation repair.

The down migration must run atomically as the table owner. Access-exclusive locks precede temporarily removing FORCE RLS, so the owner sees every tenant and writers cannot race the check. It fails if any verified provenance or bound link exists; rollback restores FORCE on failure. Legacy-only data survives a successful down migration. This does not authorize deleting retained data to make rollback succeed.

Roll back dependencies in reverse migration order. In particular, remove 0046
before 0044, and honor the retention guards in both files. The binding trigger
uses dynamic SQL that names `commit_snapshots.capture_base_ref`; dropping that
column out of order can leave the trigger installed and make future binding fail
with SQLSTATE `42703` (undefined column). Stop if either down migration rejects
retained data; do not continue with an earlier migration after that rejection.

## Regression evidence

`packages/db/test/base-config-binding.pg.test.ts` covers retained configuration
and run identities, malformed provenance, missing/wrong captured base metadata,
restricted-role binding, and guarded rollback. Run it against its owned
PostgreSQL fixture, with no inherited real database credentials:

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/base-config-binding.pg.test.ts --maxWorkers=1
pnpm verify
```

`CTR_TEST_PG_BINDIR` may select installed PostgreSQL 16 fixture binaries. Missing
binaries fail fixture setup. Running without a database-test flag skips these
PostgreSQL cases; that result is not database execution evidence. The required
hosted database workflow runs with its disposable PostgreSQL environment and
must pass on the exact reviewed head before acceptance.
