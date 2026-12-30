# Offline fixture entitlement boundaries

[fixture-entitlement-boundaries.test.ts](../../packages/db/test/fixture-entitlement-boundaries.test.ts)
projects the `cancelled` and `pending-change` rows from
[`FIXTURE_SCENARIOS`](../../packages/db/src/fixtures/billing-scenarios.ts) into
`EntitlementInterval` values and evaluates them with `selectEntitlementAt`. Expected
quotas are written independently in the test, so a fixture or selector regression
cannot update the expected values implicitly.

## Verified boundaries

- The cancelled tenant has review-unit and repository quotas of 25 and 5 one
  millisecond before `cancelledAt`. Both are absent at that instant and afterward.
- The pending-change tenant keeps 500 review units and a repository limit of 25
  through the millisecond before `pendingChangeAt`. At that instant the paid interval
  has ended and the free successor supplies 10 review units and a repository limit of 1.
- The successor's entitlement intervals are open-ended. It continues to supply those
  same quotas one millisecond before, at, and one millisecond after
  `nextPeriodEnd`.
- The two tenants' intervals share entitlement keys and are interleaved in the input.
  Evaluation gives the same results with the rows reversed. A gap selects nothing; an
  overlap fails as ambiguous. Repeated evaluation leaves the source rows unchanged and
  selects one complete quota value from the applicable interval.

## Relationship to database fixture smoke checks

This is a pure in-memory boundary test. It verifies the interval selector's behavior
against the scenario definitions, including exact millisecond transitions and
ambiguous intervals. It does not load rows into PostgreSQL or check migrations, tenant
joins, database constraints, or fixture-loader idempotency.

The database-backed checks in
[`billing-fixtures.test.ts`](../../packages/db/test/billing-fixtures.test.ts) verify
that the fixture loader writes and resolves synthetic rows in a migrated database at
selected instants. Those smoke checks complement this test: they exercise persistence
and SQL joins, while this test isolates the half-open interval boundary behavior.

These tests use fictional fixture data only. They do not access a payment processor,
mutate billing state, set real prices, or decide a production plan catalog.
