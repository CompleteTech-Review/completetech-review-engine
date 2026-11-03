# 0007 — Row Level Security for tenant isolation

- **Status:** Proposed
- **Date:** 2026-11-03
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #925

## Context

Tenant isolation today rests on composite-foreign-key invariants — every tenant-scoped
row carries `tenant_id` and every reference includes it, so a cross-tenant link cannot
exist at the FK level — plus application-layer filtering on every query (0001 header;
§1A leans on this for regulated buyers). The #920/#926/#928 review trail deferred Row
Level Security with one condition: before multi-tenant production data lands. That
window is open only while the tenant tables are empty; enabling RLS after data lands
means writing policies under live traffic, where a gap silently hides real rows.

## Decision drivers

- One missing `WHERE tenant_id = ...` is a cross-tenant leak; FK invariants constrain
  writes and relationships, not reads.
- Regulated buyers need database-enforced isolation, not only correct code (§1, §1A).
- The migration runner must see every row, including in CI migration tests.
- Request paths use pooled connections, so the tenant binding must be
  transaction-scoped (`SET LOCAL`), not session-scoped.
- Per-row policy evaluation adds planning cost; the house tenant_id-leading index
  pattern (0001–0006) already mitigates it, and the risk of enabling grows with every
  stored row.

## Options considered

| Option                                | Benefits                                                                 | Costs and risks                                                    |
| ------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Enable RLS before production data     | Database-enforced isolation from the first tenant row; cheap while empty | Policies on every table; GUC discipline in every code path         |
| FK invariants + application filtering | No change today; no planning overhead                                    | A single application bug leaks cross-tenant; weak compliance story |
| Database-per-tenant                   | Strongest isolation; simplest audit story                                | Migration fan-out, connection and cost explosion at this stage     |

## Decision

Enable Postgres Row Level Security on every table carrying `tenant_id` before
multi-tenant production data is written, enforced through a transaction-scoped
`app.tenant_id` GUC set by the connection pooler/request path.

Rules:

1. Every tenant-scoped table gets `ENABLE ROW LEVEL SECURITY` and a policy
   `USING (tenant_id = current_setting('app.tenant_id')::uuid)` with the matching
   `WITH CHECK`. From 0001: organizations, roles, members, member_roles,
   installations and repositories — the seven-table tenancy core; `tenants` is the
   root and gets no policy. From 0002–0006: policy_versions,
   repository_config_snapshots, webhook_deliveries, delivery_reconciliations,
   pull_requests, commit_snapshots, review_runs and its children, billing_accounts,
   billing_channels, subscriptions, entitlements, payment_provider_events,
   reconciliation_records, agent_configurations, fusion_groups, fusion_group_members
   and review_run_agents — all tables carrying `tenant_id`, maintained additively by
   a conformance test.
2. Each request sets `SET LOCAL app.tenant_id = '<tenant uuid>'` at transaction
   start; session-level `SET` is forbidden. An unset GUC fails the comparison, so an
   unscooped query returns no rows: fail closed.
3. `payment_provider_events` and `reconciliation_records` allow a NULL `tenant_id`;
   such rows never satisfy the policy and are written and drained only by the
   platform ingestion role, which the tenant policy does not bind.
4. Migrations run as the schema-owner role without `FORCE ROW LEVEL SECURITY`, so the
   owner sees all rows; the application role is separate, least-privilege, owns no
   tables and cannot bypass RLS.
5. Pooling must be transaction-mode; a session-mode pool must `DISCARD ALL` before
   reuse.

This decision is **Proposed** and does not authorize an enablement migration until the
owner accepts it (#925).

## Consequences

- **Positive:** isolation becomes a database guarantee stacked beneath the FK
  invariants and application filters; one application bug no longer leaks.
- **Negative:** every new table needs a policy (CI-enforced); every code path must set
  the GUC, and a forgotten one fails silently as an empty result set; pooling is
  constrained to transaction mode; small query-planning overhead.
- **Follow-ups:** add the policy conformance test; land the enablement migration only
  after owner acceptance; document the pooler configuration.
- **Reversibility:** per-table `NO ROW LEVEL SECURITY` is instant but is a security
  downgrade and requires a new ADR.

## Evidence

- `packages/db/migrations/0001_tenancy.sql` header: isolation is FK-invariant plus
  application-layer only.
- #920/#926/#928 review trail: RLS deferred "before multi-tenant production data";
  #925 tracks the open item.
- RLS overhead at production scale is **not yet measured**; tenant_id-leading indexes
  are the mitigation, not a benchmark.

## Approval

| Date       | Actor             | Action                            |
| ---------- | ----------------- | --------------------------------- |
| 2026-11-03 | Goal orchestrator | Proposed with recommended default |
