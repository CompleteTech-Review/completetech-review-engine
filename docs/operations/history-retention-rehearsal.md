# Local history retention rehearsal

## Single-relationship rehearsal

This exercise covers one dependency in [ADR-0013](../adr/0013-history-table-retention-and-purge.md). It grants no authority to archive or purge. The fixture creates a disposable PostgreSQL cluster, inserts synthetic tenant data, runs the assessment in a read-only transaction, rolls back and disposes of the cluster. Keep this exercise off shared and production databases.

Run both checks from the repository root with local dependencies and the PostgreSQL fixture prerequisites available.

```sh
CTR_FIXTURE_TESTS=1 ct-ci run -- pnpm --filter @ctr/db exec vitest run test/ledger-schema.pg.test.ts -t 'rehearses a catalog-backed'
ct-ci run -- pnpm --filter @ctr/core exec vitest run test/history-retention.test.ts
```

Expect the named database test and all core candidate tests to pass. The name filter selects the single-relationship rehearsal. If the named test skips, the fixture fails to start or any assertion fails, correct the local failure and rerun. On interruption, check the cleanup diagnostics and confirm that the owned cluster has exited. Stop if disposal cannot be confirmed.

The PostgreSQL test verifies the composite foreign key from `usage_reservations` to `review_runs`, including its `CASCADE` action. It reads a synthetic reservation and passes this relationship to the calculator using fictional states, holds and completeness assertions. The calculator accepts the fictional all-operational control and rejects a non-operational child, descendant hold, missing child or incomplete inventory. The test compares the two rows before and after assessment in the same read-only transaction. The core tests cover the time boundary, holds and graph traversal. This exercise probes only one relationship. Ledger data retains its separate classification.

Before any future production retention operation, the separate #986 work must establish complete cross-tier inventory (including all FK delete actions and composite keys), a trusted hold registry with atomic hold precedence, and an authorized archive-before-purge mechanism. The 90-day and seven-calendar-year values in the ADR are engineering defaults, with legal/tax confirmation still required. Enterprise extensions and active state must be accounted for. Verify encrypted archive read-back and an out-of-scope audit receipt, preserve forced RLS and immutability, and preserve payment, publication and webhook anti-replay/deduplication guarantees. Restricted-role provisioning, storage/KMS configuration, legal/tax/compliance approval and production execution are outside this rehearsal. Neither a passing test nor an affirmative candidate result satisfies these gates.

## Transitive catalog inventory rehearsal

Run the transitive rehearsal from the same database test file with
`CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/ledger-schema.pg.test.ts -t 'inventories transitive references'`.
It walks incoming foreign keys transitively across schemas, retains ordered composite
columns and delete actions, and terminates on cycles. It checks synthetic CASCADE,
SET NULL and RESTRICT edges and the ledger chain. The helper reports constraint
validation state. Use a consistent catalog snapshot when inspecting it; concurrent
DDL makes an inventory stale. Catalog foreign keys alone cannot discover application
references, triggers, partitions, hold state, or referencing rows hidden by RLS.
This test-only helper is not a complete dependency inventory or a purge job, and
its output cannot authorize archive or deletion.
