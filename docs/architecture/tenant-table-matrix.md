# Tenant table isolation matrix

Issue #312 (`CTR-E05-F07-T03`, `CTR-REQ-018`) requires attempted cross-tenant
reads and writes on every tenant table. The matrix lives in
`packages/db/test/tenant-table-matrix.pg.test.ts`; its explicit synthetic dependency
graph lives in `test/support/tenant-table-matrix-fixtures.ts` in the same package.
It supplements the existing tenant-session tests and does not change ADR acceptance,
service grants, policies, migrations, or production behavior.

## Coverage contract

The suite inventories the **actual migrated database**, including ordinary and
partitioned tables. Every table containing `tenant_id`, plus the `tenants` root,
must have a fixture. Every other table must appear in the following explicit
exception list. Adding, removing, or reclassifying a table therefore fails the
inventory assertion until its fixture or justified exception changes. The current
graph contains all 76 tenant tables. Neither policy presence nor an empty table
counts as a runtime probe.
Primary-key catalog identifiers are projected as `text[]` and checked for array
shape and composite-key order before constructing canary predicates. Billing
channel fixtures provide an explicit idempotency key as required by migration
`0019`; their successful same-tenant INSERT control remains required.
The graph includes migration `0047`'s immutable `review_run_change_areas`, bound
to its run's snapshot, head SHA, and tenant with a matching `ctr-areas-v1`
classification document and digest.
Migration `0066` adds a routing decision for the same run, snapshot and head
with a model version belonging to the same tenant.
Migration `0067` retains the tenant's review file analysis for that exact
run, snapshot and head, keyed by tenant and review run.

| Non-tenant table              | Reason for separate capability                           |
| ----------------------------- | -------------------------------------------------------- |
| `schema_migrations`           | Global migration journal                                 |
| `plans`                       | Global public/private plan catalog                       |
| `agent_manifests`             | Global versioned agent catalog                           |
| `security_audit_events`       | Unknown-tenant denial audit; no invented tenant identity |
| `webhook_installation_routes` | Global installation routing metadata                     |
| `webhook_dispatch_routes`     | Global due-work routing metadata                         |
| `webhook_consumer_routes`     | Global queued-reference routing metadata                 |
| `installation_control_grants` | Administrator-owned role-to-installation grants          |

The nullable-tenant `payment_provider_events` and `reconciliation_records` are
**included**. Their tenant-assigned rows receive the full matrix, and their
unassigned ingestion rows receive separate SELECT/INSERT/UPDATE/DELETE quarantine
checks. The global exceptions do not receive tenant-role table grants.

## Runtime probes and controls

Each table receives populated, primary-key-addressable canaries for two synthetic
tenants. The suite attempts SELECT, INSERT, UPDATE, and DELETE in both directions.
INSERT candidates have fresh keys and already seeded dependencies; a same-tenant
attempt runs against the exact same candidate before the administrative canary
insert. Tenant INSERT probes use plain INSERT and assert the affected-row count;
only administrative seeding requests `RETURNING`. Otherwise an intact SELECT
policy on returned rows could mask a broken INSERT write check. SELECT must see
one own row and zero foreign rows. Foreign UPDATE and
DELETE must affect zero rows, including on append-only tables. UPDATE uses a
no-op assignment so a table's immutable identity constraints cannot reject a
changed value before the visibility assertion is meaningful.

The role has explicit DML privileges but is non-owner, non-superuser, non-bypass,
and has no memberships. PostgreSQL `current_user` and `row_security_active` are
checked. The fixture administrator uses transaction-local `SET ROLE` for probes;
this is real PostgreSQL role enforcement, not a separate service-login or
connection-factory test. That arrangement keeps administrative seeding, role
switching, negative-control DDL, and cleanup inside owned rollback scopes.
Existing tenant-session tests separately exercise actual logins and checkout
validation.

Same-tenant UPDATE/DELETE controls must either affect one row or raise the
explicit table-specific immutable, transition, or operator guard SQLSTATE. The
suite also runs an independent rollback transaction with **only the target table's
RLS disabled before seeding the same synthetic graph**, then repeats the foreign
INSERT, read, and mutation. Plain INSERT must succeed unless an explicitly named
operator, parent-visibility, or AFTER-trigger child guard still denies it. This ordering avoids changing a table while deferred constraint
trigger events are pending; it does not suppress or force those events. The read
must expose the canary and the mutation must match the same-tenant control.
An append-only error is consequently distinguishable from a correctly invisible
foreign row: accepting arbitrary errors for the foreign mutation would fail this
sensitivity check. Each mode verifies that transaction rollback restored both RLS
flags. Triggers and constraints are never disabled, and the complete-graph case
still explicitly validates every deferred constraint.

Some INSERT paths deliberately reject tenant callers regardless of tenant
identity: routed installations, repository installation bindings, installation
lifecycle state/receipts, and provider activation reviews. Their same-tenant
operator guard is checked, and the correctly privileged seed must succeed.
Other BEFORE INSERT triggers read parent rows through RLS: member roles, ledger
reservations/events/settlements, consensus decisions, planner send resolutions,
and evaluation results. Their explicit foreign-parent error is checked against
a successful same-tenant INSERT. These failures establish denied access through
the composed database controls; they are not misreported as isolated proof of the
target table's INSERT `WITH CHECK` policy. Each such table still receives the
populated SELECT/UPDATE/DELETE sensitivity probes above.

Two AFTER INSERT paths have additional guards after the target's own write check.
Inserting a tenant seeds seven `roles`; inserting a model invocation emits a
`usage_events` row whose BEFORE trigger reads `usage_reservations`. With target
RLS intact, a foreign INSERT must still fail with `42501`. With only the target
disabled, the matrix requires the exact synthetic child-policy/hidden-reservation
error and trigger context. Separate rollback controls disable the named RLS
dependencies one at a time: tenant creation succeeds only after `roles` is also
visible; invocation insertion progresses from hidden reservation to child-policy
denial, then succeeds after all three named policies are disabled. The successful
controls verify the seven generated roles or the exact generated ledger event.
All triggers and constraints remain active, and rollback restores every flag.

The two nullable ingestion tables also receive a check-only counterfactual. Within
an owned rollback transaction, both policy `WITH CHECK` clauses become permissive,
while their SELECT `USING` predicates and all other policy fields remain intact.
Plain foreign and unassigned INSERTs then succeed, whereas the old INSERT with
`RETURNING` still raises `42501` and foreign SELECT still sees zero rows. The same
probes reject under the unchanged policies, and rollback must restore both complete
policy definitions. This demonstrates the INSERT probe's sensitivity separately
from SELECT visibility; it does not change any deployed policy.
Policy comparisons use catalog expression trees and metadata, retaining referenced
function identities without depending on search-path-sensitive pretty-printing.
Only the write-check expression may change in the counterfactual; both policy
definitions must be restored exactly after rollback.

Every probe rolls back. A separate complete-graph test forces deferred constraints
immediate, including billing-channel completeness and model-pool membership.
The individual INSERT probes exercise statement acceptance; they do not claim
that a partially assembled dependency graph is independently committable.
The fixture supervisor owns the entire cluster lifecycle. No caller-provided
`DATABASE_URL` is used for matrix DDL or fixture cleanup.

## Running and evidence

Use the repository's pinned Node/pnpm environment and an owned disposable
PostgreSQL installation with the fixture binaries available:

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db test test/tenant-table-matrix.pg.test.ts
```

`DB_TESTS_REQUIRED=1` also enables the matrix, matching the existing owned-fixture
suites and database CI gate. `CTR_TEST_PG_BINDIR` selects the PostgreSQL binary
directory. The existing test glob discovers the new file; no shared configuration
edit is required. Missing fixture binaries must fail an enabled run. An unflagged
run that skips the suite, a typecheck, or fixture-source inspection is **not**
runtime isolation evidence. Record enabled PostgreSQL results on the reviewed
commit before claiming the issue's acceptance is satisfied.

The explicit graph exceeds the usual small-diff guideline because 76 tables have
different required data, composite references, and trigger preconditions. It is
kept separate from the common probe algorithm for review. Removing the new test,
fixture, and this document reverts the change without database or application
behavior changes. No changeset is needed for this test-only work.
