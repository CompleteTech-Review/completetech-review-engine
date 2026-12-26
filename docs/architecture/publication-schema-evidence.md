# Publication schema hardening evidence

Issue #949's schema and test work was already present on main. Migration
`0016_publication_scope_hardening.sql` rejects non-scope target columns on
suppressions and overrides and adds `overrides_tenant_run_idx` on
`(tenant_id, review_run_id)`. Migration `0012_publication_schema.sql` requires
the selected targets and freezes suppression identity.

The `stores publications, checks, feedback, suppressions and overrides` case in
`packages/db/test/migrations.test.ts` exercises the following against PostgreSQL:

- Suppression ID changes and infinite `revoked_at` are rejected; revocation uses
  `clock_timestamp()` and cannot be reversed. A negative-infinity `created_at`
  is rejected by the dedicated finite-creation-time constraint, independently of
  the expiry ordering check.
- Feedback referencing a finding and a publication from different runs is rejected.
- Overrides missing a rule, repository or policy target, and overrides or suppressions
  with conflicting targets, are rejected.
- A queued check with a stale conclusion is rejected; a completed stale check is accepted.

The PostgreSQL 16 catalog fixture in `packages/db/test/fixtures/migration-catalog-pg16.json`
also records the finite-creation-time and scope constraints and parent-run index. These tests require the
repository's PostgreSQL test infrastructure; a skipped test is not evidence of a pass.

## Remaining work

The M1 runtime still needs durable publication and feedback writes through migration 0012. `MockReviewPublisher` is a local single-writer adapter, and
`mapGitHubFeedbackDelivery` maps verified deliveries to signals using a caller-provided
index; neither is a durable database integration. The runtime implementers must bind
published GitHub objects to tenant, run and finding identities, and handle retries and
feedback safely in the vertical slice. The current feedback table rejects `override` and `suggestion_applied`
and permits publication-only rows. Persistence must support both signal kinds and require a finding link
for captured feedback, as specified in the [GitHub app feedback requirements](../../packages/github-app/README.md#feedback-signals) under #782.
The aggregate check lifecycle's durable worker
integration is also open as described in [its evidence](aggregate-check-lifecycle.md).

A tenant with retained history cannot yet be safely hard-deleted. The retention team
must implement hold checks backed by a trusted registry, complete cross-tier
foreign-key closure, verified archival and restricted purge under
[ADR-0013](../adr/0013-history-table-retention-and-purge.md)
and its tracking issue #986. The owner and legal/tax/compliance must confirm the
applicable statutory floors before production purge activation.

The original [single-relationship rehearsal](../operations/history-retention-rehearsal.md#single-relationship-rehearsal)
assesses the foreign key from `usage_reservations` to `review_runs`. The separate
[transitive catalog inventory rehearsal](../operations/history-retention-rehearsal.md#transitive-catalog-inventory-rehearsal)
added in #1585 follows incoming foreign keys across schemas, preserves composite-key
column order and delete actions, and terminates on cycles. It verifies the dependency
chain from `review_runs` through `usage_reservations` to `usage_settlements`. Both
assessments run in read-only transactions and grant no purge authority.
