# Local history retention rehearsal

## Ledger descendant rehearsal

This exercise covers a bounded dependency sample in [ADR-0013](../adr/0013-history-table-retention-and-purge.md). It grants no authority to archive or purge. The fixture creates a disposable PostgreSQL cluster, inserts synthetic tenant data, runs assessment in a repeatable-read, read-only transaction, rolls back and disposes of the cluster. Keep this exercise off shared and production databases.

Run the fixture check from the repository root with local dependencies and the PostgreSQL fixture prerequisites available:

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/ledger-schema.pg.test.ts -t 'rehearses a catalog-backed ledger reference without mutating during assessment'
```

Expect the named database test to pass. If it skips, the fixture fails to start or an assertion fails, correct the local failure and rerun. On interruption, check the cleanup diagnostics and confirm that the owned cluster has exited. Stop if disposal cannot be confirmed.

The target sample contains one review run, one reservation, one event and one settlement (four assessed rows), plus an unrelated run and a second tenant reservation. The test checks composite FK columns and actions: `review_runs` to `usage_reservations` (`CASCADE`), `review_runs` to `usage_events` (`CASCADE`), `usage_reservations` to `usage_events` (`CASCADE`), and `usage_reservations` to `usage_settlements` (`RESTRICT`). Row queries include tenant scope and follow the reservation links. The unrelated run has only its own reservation, and lookup for the target run under the second tenant finds no rows.

Observed relationships feed the operational candidate check. Ledger descendants are classified as retained history, so the target is ineligible under ADR-0013. A held descendant also blocks the parent; missing settlement visibility and an explicitly incomplete dependency inventory remain inconclusive and ineligible. The test compares the run, reservation, event and settlement rows before and after assessment in the read-only transaction. Assessment performs no mutation.

## Transitive catalog inventory rehearsal

Run the transitive catalog check from the repository root with local dependencies and the PostgreSQL fixture prerequisites available:

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/ledger-schema.pg.test.ts -t 'inventories transitive references and cycles without changing the catalog'
```

The test covers synthetic `CASCADE`, `SET NULL` and `RESTRICT` edges and cycles. Catalog foreign keys alone cannot discover application references, triggers, partitions, hold state, or referencing rows hidden by RLS. These bounded test fixtures are not a complete dependency inventory or a purge job, and their output cannot authorize archive or deletion.

Before any future production retention operation, separate #986 work must establish complete cross-tier inventory, a trusted hold registry with atomic hold precedence, and an authorized archive-before-purge mechanism. The 90-day and seven-calendar-year values in the ADR are engineering defaults, with legal/tax confirmation still required. Enterprise extensions and active state must be accounted for. Verify encrypted archive read-back and an out-of-scope audit receipt, preserve forced RLS and immutability, and preserve payment, publication and webhook anti-replay/deduplication guarantees. Restricted-role provisioning, storage/KMS configuration, legal/tax/compliance approval and production execution are outside this rehearsal. Neither a passing test nor an affirmative candidate result satisfies these gates.
