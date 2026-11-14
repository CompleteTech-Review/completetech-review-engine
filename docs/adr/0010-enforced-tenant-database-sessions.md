# 0010 — Enforced tenant database sessions

- **Status:** Accepted (delegated engineering decision)
- **Date:** 2026-11-13
- **Owner:** CompleteTech LLC
- **Supersedes:** [0007](0007-row-level-security.md), the proposed RLS design
- **Tracking:** #310, `CTR-E05-F07-T01`, `CTR-REQ-018`

## Authority and scope

The current program instruction explicitly delegates implementation and documented
project decisions to the orchestrator. This records that delegated decision; it
does not claim a separate human security review or approval of an unavailable
original specification. The earlier proposal remains as historical reasoning.
AWS, Terraform and Temporal Cloud decisions are unchanged.

## Decision

Apply `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` to every current
table containing `tenant_id`, and to the `tenants` root using its `id`. The policy
predicate compares that key to a validated transaction-local `app.tenant_id`.
Missing, empty or malformed context fails closed with a fixed database error.
Each table has both a permissive access policy and a restrictive guard with the
same predicate; an additional broad permissive policy cannot widen tenant access.

The former proposal allowed owner and ingestion bypass. This decision does not:

- A normal table owner is also subject to the forced policy. Owners can alter
  DDL, so a service credential must not own its schema or tables.
- PostgreSQL superusers and `BYPASSRLS` roles are outside RLS by PostgreSQL design.
  They are migration/operator credentials and are rejected by service guards.
- `NULL` tenant payment events remain quarantined from tenant services. No
  implicit ingestion bypass is added. A future ingestion path needs its own
  narrow, reviewed permission contract.
- Unknown-tenant security denials remain in `security_audit_events`, a separate
  global append-only store. Tenant credentials cannot access that table; the
  existing denial writer checks a separate non-privileged, narrowly granted role.

No database login, password, cluster role or production grant is created by this
migration. Operators provision distinct migration, tenant and global-audit
credentials. Tests demonstrate that separation in disposable databases.

## Service connections

Application code uses the data package, not a database driver directly. The
tenant transaction factory owns its pool and exposes only a guarded query facade.
On every checkout it clears session state, checks the current role and policy
coverage, starts a transaction, and sets the validated tenant with `SET LOCAL`.
Its search path puts `pg_catalog` first and `pg_temp` explicitly last. On success
it commits and clears session state; on failure, abort or deadline it discards
the connection. A facade retained after its callback returns cannot query again.

Credentials are rejected if they are privileged, can assume another role, own
protected objects, can create schema objects or truncate protected tables, or
can invoke a security-definer function or access a view, materialized view or foreign
table in non-system schemas. These derived relations can expose owner-visible
rows without applying the caller’s tenant policy. New tenant
tables without the RLS guard cause the connection check to fail closed.

SQL text and tenant identity still come from trusted server code. This does not
make an arbitrary SQL execution endpoint safe, nor prevent a deliberately
malicious trusted callback from changing its own custom PostgreSQL setting.
Authentication and role authorization must establish the tenant before calling
the factory. This decision does not claim that the still-pending identity and
authorization integrations are already connected.

## Migration and rollout

Migration credentials remain separate from runtime credentials. Backfills across
tenants run under approved migration privileges; `row_security = off` alone is
not a bypass for an ordinary role. Production rollout must provision restricted
service credentials and update callers before granting multi-tenant access.

The fixture rollback inspector remains an owned-database administrative tool. It
temporarily removes `FORCE` while holding exclusive locks inside a transaction,
inspects all rows with filtering disabled, restores the flag, then applies down
migrations. Any error rolls the whole operation back. It never accepts a caller
database and never changes the privilege of the restricted fixture owner.

Migration0028 uses the same bounded owner DDL authority for its new foreign key
validation (#1107). Under the runner's existing per-file transaction, it acquires
`ACCESS EXCLUSIVE` locks on `commit_snapshots` and `installations`, temporarily
removes `FORCE` on those two tables, creates and validates the foreign key across
all tenants, then immediately restores `FORCE`. RLS remains enabled and policies
are unchanged. Locks remain held until transaction completion; an error restores
the original flags and schema on rollback. This permits a non-superuser,
`NOBYPASSRLS` table owner to migrate without tenant context. It grants no runtime
privilege and does not change service credentials. Direct SQL application must
preserve the atomic transaction wrapper; autocommit execution is unsupported.

## Verification and limitations

Real PostgreSQL 16 tests exercise non-owner service logins, forced owner access,
cross-tenant reads/writes/references, missing context, role and privilege
rejection, policy coverage, pooled reuse, temporary-object shadowing, late facade
use and cancellation. Catalog and migration inverse tests remain required.

No live database deployment or production capacity claim follows from these
tests. Database administrators can always alter the controls; this boundary is
for application service credentials. Reverting RLS in a deployed database is a
security downgrade requiring an explicit replacement decision, not a routine
rollback. The down migration is for disposable compatibility tests.

## Ingress metadata capability extension (2026-11-13)

Refs #292 and #895. The delegated implementation authority permits this narrow
extension; no independent human security approval is claimed. Durable ingress
requires a tenant identity lookup before payload access and discovery of due opaque
references across tenants. Neither capability is granted to the tenant role.
Migration0023 introduces metadata-only routing projections, maintained atomically
by trigger entry points revoked from PUBLIC. Their definer search path is fixed
and relation references are schema-qualified. The separate read-only metadata
credential is checked against exact relation/column capabilities on each checkout.
Operator-only guards protect source installation identity, suspension and repository
binding writes even if a tenant role accidentally holds broad table DML grants.

The tenant factory's global-store guard extends from the original explicit audit
store to every ordinary base relation in the configured schema outside the
protected tenant-table set. Tenant credentials need no migration journal read.
Global catalog reads, including plan catalogs, require an explicitly reviewed
separate capability rather than an implicit tenant grant. Table and column grants
on present or future global relations cause the tenant credential check to fail.
The existing forced-RLS, role, ownership, derived relation, cancellation, local
context and commit controls remain in force.

Installation and repository authority is app-qualified. Unknown/bootstrap/control
inbox and lifecycle behavior under #281 remain outside this bounded ingress slice.
Local reference qualification is synthetic protocol evidence, not production
workload or AWS deployment qualification.
