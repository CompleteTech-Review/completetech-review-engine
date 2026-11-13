# Review operations telemetry dashboard

<!-- ctr-key: CTR-E21-F11-T02 -->

Source of truth: [`infra/observability/dashboards/review-operations.json`](../../infra/observability/dashboards/review-operations.json).
The dashboard covers the queue, agent-failure and false-positive review telemetry for a
single tenant.

## Panels

- **Queue depth and status** — open `review_runs` by lifecycle status. A queue that keeps
  growing, or a run that stays `queued`/`running` for more than ten minutes, is an
  operator action: inspect the worker and Temporal history before admitting more work.
- **Agent failure rate** — failed `review_run_agents` divided by all agent runs, by
  agent key and stage, including multiple versions of the same agent. The dedicated
  datasource can read only the global manifest catalog's `id` and `key` columns
  needed to preserve that aggregate. Investigate any failed mandatory agent
  immediately; investigate a rate above 10% as a quality/availability issue. Correlate with the `review.run` and `gen_ai.chat`
  spans from [observability.md](../architecture/observability.md).
- **False-positive rate** — distinct findings marked `false_positive` or `dismiss` divided
  by all findings. Review the weekly trend with the quality and pricing owners; a rising
  rate feeds both the evaluation corpus and the cost-per-PR pricing review
  ([spend telemetry](../architecture/spend-telemetry.md)).

## Import

Use Grafana 11 or newer with a **separate PostgreSQL datasource for each tenant**.
A datasource is an administrative capability: restrict access in Grafana to the
operators authorized for that tenant. Never use a shared migration, owner,
superuser, `BYPASSRLS`, or general application credential.

1. A trusted database administrator runs the checked-in provisioning script for
   an existing tenant UUID and a **new** dedicated login. Role names must start
   with `ctr_dashboard_` followed by 1–40 lowercase letters, digits or underscores.
   Use an approved connection service/secret reference for the administrator;
   keep credentials out of command arguments and shell history.

   ```sh
   psql service=ctr-admin --no-psqlrc \
     --set database_schema=public \
     --set dashboard_role=ctr_dashboard_example \
     --set tenant_id=11111111-1111-1111-1111-111111111111 \
     --file infra/observability/provision-telemetry-reader.sql
   ```

2. Configure authentication for the new login through the approved secret
   manager and database authentication mechanism. The script accepts and emits
   no password. Configure the corresponding Grafana datasource with that login,
   TLS with certificate verification, and the intended database. Open a new
   connection after provisioning so database-specific role defaults take effect.
3. The script grants only the columns needed by the dashboard. Existing enforced
   tenant policies remain in place. Provisioning rejects missing/disabled or
   unforced RLS, altered/missing tenant policies, inherited database/schema CREATE,
   unsafe relation/sequence grants and callable security-definer functions. Additional
   restrictive `SELECT` policies pin
   the login to the administrator-selected UUID on every readable tenant table.
   The default `app.tenant_id` and search path make direct dashboard queries work;
   changing a session setting cannot authorize another tenant. The read-only
   transaction default is convenience; the column grants and policies enforce
   access even if a client changes that default.
4. Import `review-operations.json` and select the **matching tenant datasource**.
   Its **Tenant** variable lists only that login's tenant. A dropdown, URL
   parameter or SQL filter never grants tenant access. Changing it to another
   tenant returns no matching rows. Missing/malformed tenant state fails closed.
5. The dashboard refreshes every minute. The time picker is for navigation; the
   panels show current-state aggregates.

The script is an administrator operation, not a migration or self-service tenant
selector. Its transaction rolls back for an unknown tenant or an existing role;
never grant a reader role membership in another role or reuse it for another
tenant. Keep schema creation and unsafe security-definer functions unavailable
as required by [the tenant database contract](../architecture/tenant-database.md).
This is a separately checked direct-SQL dashboard capability. Its explicit
`agent_manifests(id, key)` grant exposes global catalog identifiers, not manifest
documents. The general application `openTenantDatabase` factory intentionally
rejects this credential as `unsafe_role` because that factory forbids global
base-table privileges. Grafana does not use that factory. Do not weaken the
application guard or treat this dedicated login as a general application role.

For credential rotation, issue a new secret through the approved authentication
mechanism and update the datasource. Reconnect its pool and retire the old secret.
For revocation, disable the login, terminate its existing sessions, and remove
its datasource; disabling new logins alone does not revoke existing connections.
Drop its five named restrictive policies and revoke its grants before dropping
an unused role. Retain the existing tenant RLS policies. Adding another dashboard
table requires a reviewed column grant **and** a tenant-pinned restrictive policy
before exposing it to this credential.

Local PostgreSQL tests execute the shipped script and all panel queries with a
real restricted login, including client tenant-switch attempts, reconnects,
mutation and sensitive-column denials, approved global catalog columns, deliberate
application-factory rejection, and atomic rejection of deployment-policy or
PUBLIC-privilege drift. A safe deployment is provisioned in the drift fixture
first, so unrelated catalog errors cannot serve as evidence of drift rejection.
They do not certify a deployed Grafana installation, secret delivery or production
operator authorization.

## Safety and privacy

The dashboard exposes lifecycle status, agent/stage identifiers, finding counts and
feedback counts. It does not select prompt text, file contents or finding bodies. Keep the
database role restricted to the provisioned columns and pinned tenant tables.
The global manifest catalog's `id` and `key` are the only approved global columns;
finding bodies, manifest documents and feedback bodies are not granted to this login.

## Links

- [Dashboard JSON](../../infra/observability/dashboards/review-operations.json)
- [Observability baseline](../architecture/observability.md)
- [Spend telemetry](../architecture/spend-telemetry.md)
- [Cost-per-PR reporting](../architecture/cost-per-pr-reporting.md)
- Issue #720
