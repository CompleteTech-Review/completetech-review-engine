import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrations.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';
import {
  insertStep,
  matrixSteps,
  quote,
  type MatrixStep,
} from './support/tenant-table-matrix-fixtures.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const role = 'tenant_table_matrix_service';
// These are global capabilities, NOT omitted tenant fixtures. Nullable tenant_id
// payment rows stay in the matrix; their unassigned rows are tested separately.
const globalTables: Record<string, string> = {
  schema_migrations: 'Migration journal, owned by the migration runner.',
  plans: 'Global public/private plan catalog; tenant grants are forbidden.',
  agent_manifests: 'Global versioned agent catalog; tenant grants are forbidden.',
  security_audit_events: 'Unknown-tenant denials; separate append-only audit capability.',
  webhook_installation_routes:
    'Global installation routing identity; separate metadata capability.',
  webhook_dispatch_routes: 'Global due-work routing identity; separate metadata capability.',
  webhook_consumer_routes:
    'Global queued-reference routing identity; separate metadata capability.',
  installation_control_grants: 'Administrator-owned role-to-installation capability grants.',
};
const specimens = matrixSteps(randomUUID(), 1);
const tableNames = [
  ...new Set(specimens.filter((s) => !globalTables[s.table]).map((s) => s.table)),
];
const operatorOnly = new Set([
  'installations',
  'repository_installation_bindings',
  'installation_lifecycle_state',
  'installation_lifecycle_receipts',
  'provider_activation_reviews',
]);
const immutable = new Map<string, string>([
  ...[
    'audit_events',
    'finding_evidence',
    'finding_votes',
    'resolution_events',
    'consensus_decisions',
    'feedback_signals',
    'overrides',
    'workflow_versions',
    'workflow_stages',
    'usage_events',
    'usage_settlements',
    'planner_drafts',
    'planner_attempts',
    'planner_comment_fences',
    'planner_delivery_observations',
    'planner_dry_run_authorizations',
    'planner_ignored_deliveries',
    'planner_send_resolutions',
  ].map((name): [string, string] => [name, 'P0001']),
  ...[
    'review_execution_evidence',
    'review_run_change_areas',
    'webhook_workflow_receipts',
    'provider_connection_versions',
    'model_registry_versions',
    'allowed_model_pool_versions',
    'allowed_model_pool_members',
    'tier_mapping_versions',
    'eval_corpora',
    'eval_results',
    'evidence_artifacts',
    'eval_runs',
  ].map((name): [string, string] => [name, '23514']),
]);
// BEFORE INSERT invoker triggers consult parent rows through the parent's RLS.
// These explicit failures are not claimed to prove the target's WITH CHECK.
const parentHidden: Record<string, string> = {
  member_roles: '23503',
  usage_reservations: '23503',
  usage_events: '23503',
  usage_settlements: '23503',
  consensus_decisions: 'P0001',
  planner_send_resolutions: 'P0001',
  eval_results: '23514',
};
function controlError(table: string, operation: 'UPDATE' | 'DELETE'): string | undefined {
  if (operatorOnly.has(table) && (table !== 'installations' || operation === 'DELETE'))
    return '42501';
  if (immutable.has(table)) return immutable.get(table);
  if (['planner_sessions', 'planner_receipts'].includes(table)) return 'P0001';
  if (operation === 'UPDATE' && ['member_roles', 'usage_reservations'].includes(table))
    return 'P0001';
  if (
    operation === 'DELETE' &&
    ['webhook_deliveries', 'webhook_outbox', 'suppressions'].includes(table)
  )
    return 'P0001';
  if (
    operation === 'DELETE' &&
    [
      'review_workflow_handoffs',
      'provider_connection_states',
      'model_registry_states',
      'model_use_grant_locks',
      'model_use_grants',
    ].includes(table)
  )
    return '23514';
  return undefined;
}

describe.skipIf(!enabled)('every migrated tenant table: populated CRUD isolation matrix', () => {
  let fixture: DisposablePostgres;
  let inventory: { name: string; tenant: boolean; keys: string[] }[];
  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    await runMigrations(fixture.worker, {
      directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
      schema: fixture.schema,
    });
    inventory = (
      await fixture.admin.query<{ name: string; tenant: boolean; keys: string[] }>(
        `
      SELECT c.relname AS name, c.relname='tenants' OR EXISTS (
        SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id'
        AND a.attnum>0 AND NOT a.attisdropped) AS tenant,
        ARRAY(SELECT a.attname::text FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum,ord)
          JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.attnum
          WHERE i.indrelid=c.oid AND i.indisprimary ORDER BY k.ord) AS keys
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 AND c.relkind IN ('r','p') ORDER BY c.relname`,
        [fixture.schema],
      )
    ).rows;
    await fixture.admin.query(
      `CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT`,
    );
    await fixture.admin.query(`GRANT USAGE ON SCHEMA ${quote(fixture.schema)} TO ${role}`);
    for (const table of inventory.filter((t) => t.tenant)) {
      await fixture.admin.query(
        `GRANT SELECT,INSERT,UPDATE,DELETE ON ${quote(fixture.schema)}.${quote(table.name)} TO ${role}`,
      );
    }
    await fixture.admin.query(
      `GRANT USAGE ON ALL SEQUENCES IN SCHEMA ${quote(fixture.schema)} TO ${role}`,
    );
  }, 30_000);
  afterAll(async () => {
    await fixture?.close();
  });

  async function transaction(use: (client: PoolClient) => Promise<void>) {
    const client = await fixture.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path=${quote(fixture.schema)},public,pg_catalog`);
      await use(client);
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }
  }
  async function seed(client: PoolClient, step: MatrixStep) {
    for (const statement of step.before ?? []) await client.query(statement);
    if (step.table.startsWith('installation_lifecycle_')) {
      // This guard requires the actual table owner, even for an administrator.
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [step.row['tenant_id']]);
      await client.query(`SET LOCAL ROLE ${quote(String(fixture.worker.options.user))}`);
    }
    // On failure the outer transaction owns rollback; issuing RESET ROLE in an
    // aborted transaction would mask the original fixture error with 25P02.
    const result = await client.query(insertStep(step, true));
    await client.query('RESET ROLE');
    return result;
  }
  async function probe(client: PoolClient, tenant: string, text: string, values: unknown[] = []) {
    await client.query('SAVEPOINT probe');
    try {
      await client.query(`SET LOCAL ROLE ${role}`);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      const result = await client.query(text, values);
      return { count: result.rowCount, code: undefined };
    } catch (error) {
      return { count: null, code: (error as { code?: string }).code };
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT probe');
      await client.query('RELEASE SAVEPOINT probe');
    }
  }

  it('requires an explicit fixture for every tenant table and a justified global exception for every other table', () => {
    expect(inventory.filter((t) => t.tenant).map((t) => t.name)).toEqual([...tableNames].sort());
    expect(inventory.filter((t) => !t.tenant).map((t) => t.name)).toEqual(
      Object.keys(globalTables).sort(),
    );
    // PostgreSQL name[] is not decoded as a string[] by the default pg parser.
    // A nonempty wire-format string must not pass as an inventory of key names.
    for (const table of inventory.filter((t) => t.tenant)) {
      expect(Array.isArray(table.keys), `${table.name} primary-key array`).toBe(true);
      expect(table.keys.every((key) => typeof key === 'string' && key.length > 0)).toBe(true);
    }
    expect(inventory.filter((t) => t.tenant).every((t) => t.keys.length > 0)).toBe(true);
    expect(inventory.find((t) => t.name === 'tenants')?.keys).toEqual(['id']);
    expect(inventory.find((t) => t.name === 'review_run_change_areas')?.keys).toEqual([
      'tenant_id',
      'review_run_id',
    ]);
  });

  it('uses a non-owner, non-bypass role with real PostgreSQL row security active', async () => {
    await transaction(async (client) => {
      await client.query(`SET LOCAL ROLE ${role}`);
      const identity = await client.query(
        `SELECT current_user AS name, rolsuper, rolbypassrls,
        EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relowner=r.oid) AS owns_tables,
        EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid) AS memberships
        FROM pg_roles r WHERE rolname=current_user`,
        [fixture.schema],
      );
      expect(identity.rows).toEqual([
        {
          name: role,
          rolsuper: false,
          rolbypassrls: false,
          owns_tables: false,
          memberships: false,
        },
      ]);
      for (const table of tableNames) {
        expect(
          (await client.query('SELECT row_security_active($1::regclass) AS active', [table])).rows,
        ).toEqual([{ active: true }]);
      }
    });
  });

  it.each(tableNames)(
    '%s rejects both directions of cross-tenant SELECT/INSERT/UPDATE/DELETE',
    async (table) => {
      const relation = `${quote(fixture.schema)}.${quote(table)}`;
      const policyFlags = async () =>
        (
          await fixture.admin.query(
            'SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass',
            [relation],
          )
        ).rows;
      const originalPolicy = await policyFlags();
      for (const missingRls of [false, true]) {
        await transaction(async (client) => {
          // Change the owned counterfactual before seeding rows: PostgreSQL rejects
          // ALTER TABLE while their deferred constraint-trigger events are pending.
          // Each mode uses the same graph and controls; rollback restores flags/data.
          if (missingRls)
            await client.query(`ALTER TABLE ${quote(table)} DISABLE ROW LEVEL SECURITY`);
          const tenants = [randomUUID(), randomUUID()];
          const scenarios = tenants.map((tenant, index) => matrixSteps(tenant, index + 1));
          const index = scenarios[0]!.findIndex((step) => step.table === table);
          for (let i = 0; i < index; i++)
            for (const scenario of scenarios) await seed(client, scenario[i]!);
          const rows: Record<string, unknown>[] = [];
          for (let direction = 0; direction < 2; direction++) {
            const step = scenarios[direction]![index]!;
            for (const statement of step.before ?? []) await client.query(statement);
            const insert = insertStep(step);
            const own = await probe(client, tenants[direction]!, insert.text, insert.values);
            expect(own, `${table} same-tenant INSERT control`).toEqual(
              operatorOnly.has(table)
                ? { count: null, code: '42501' }
                : { count: 1, code: undefined },
            );
            // Plain INSERT must fail on its own. RETURNING would additionally
            // apply SELECT visibility and could hide a permissive WITH CHECK.
            const foreign = await probe(
              client,
              tenants[1 - direction]!,
              insert.text,
              insert.values,
            );
            const insertGuard = operatorOnly.has(table) ? '42501' : parentHidden[table];
            const foreignCode = missingRls ? insertGuard : (parentHidden[table] ?? '42501');
            expect(foreign, `${table} foreign INSERT, missing RLS=${missingRls}`).toEqual({
              count: foreignCode ? null : 1,
              code: foreignCode,
            });
            // Actual operator insertion proves the candidate is valid even where
            // ordinary tenant writes are deliberately prohibited.
            rows.push(
              (await seed(client, { table: step.table, row: step.row })).rows[0] as Record<
                string,
                unknown
              >,
            );
          }
          const keys = inventory.find((t) => t.name === table)!.keys;
          const predicate = keys.map((key, i) => `${quote(key)}=$${i + 1}`).join(' AND ');
          const tenantColumn = table === 'tenants' ? 'id' : 'tenant_id';
          for (let direction = 0; direction < 2; direction++) {
            const values = keys.map((key) => rows[direction]![key]);
            const owner = tenants[direction]!;
            const other = tenants[1 - direction]!;
            const select = `SELECT * FROM ${quote(table)} WHERE ${predicate}`;
            expect(await probe(client, owner, select, values)).toEqual({
              count: 1,
              code: undefined,
            });
            if (!missingRls)
              expect(await probe(client, other, select, values)).toEqual({
                count: 0,
                code: undefined,
              });
            for (const operation of ['UPDATE', 'DELETE'] as const) {
              const statement =
                operation === 'UPDATE'
                  ? `UPDATE ${quote(table)} SET ${quote(tenantColumn)}=${quote(tenantColumn)} WHERE ${predicate} RETURNING *`
                  : `DELETE FROM ${quote(table)} WHERE ${predicate} RETURNING *`;
              const code = controlError(table, operation);
              const expected = { count: code ? null : 1, code };
              expect(
                await probe(client, owner, statement, values),
                `${table} same-tenant ${operation} control`,
              ).toEqual(expected);
              if (!missingRls) {
                expect(
                  await probe(client, other, statement, values),
                  `${table} foreign ${operation} must not even reach a row trigger`,
                ).toEqual({ count: 0, code: undefined });
              } else {
                // Mutation sensitivity: only this target's RLS is disabled. A
                // constraint/append-only rejection differs from zero matching rows.
                expect(await probe(client, other, select, values)).toEqual({
                  count: 1,
                  code: undefined,
                });
                expect(
                  await probe(client, other, statement, values),
                  `${table} ${operation} sensitivity to missing RLS`,
                ).toEqual(expected);
              }
            }
            expect((await client.query(select, values)).rows).toEqual([rows[direction]]);
          }
        });
        expect(await policyFlags(), `${table} rollback restores both RLS flags`).toEqual(
          originalPolicy,
        );
      }
    },
    30_000,
  );

  it('validates the complete synthetic graphs including deferred billing and pool constraints', async () => {
    await transaction(async (client) => {
      for (const [index, tenant] of [randomUUID(), randomUUID()].entries()) {
        for (const step of matrixSteps(tenant, index + 1)) await seed(client, step);
      }
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    });
  }, 30_000);

  it.each(['payment_provider_events', 'reconciliation_records'])(
    '%s INSERT probes detect permissive write checks even when SELECT remains isolated',
    async (table) => {
      const definitions = async () =>
        (
          await fixture.admin.query<{
            policyname: string;
            permissive: string;
            roles: string;
            cmd: string;
            qual: string;
            with_check: string;
          }>(
            `SELECT policyname,permissive,roles::text,cmd,qual,with_check
             FROM pg_policies WHERE schemaname=$1 AND tablename=$2 ORDER BY policyname`,
            [fixture.schema, table],
          )
        ).rows;
      const original = await definitions();
      expect(original.map((policy) => policy.policyname)).toEqual([
        'ctr_tenant_access',
        'ctr_tenant_guard',
      ]);
      for (const permissiveCheck of [false, true]) {
        await transaction(async (client) => {
          if (permissiveCheck) {
            for (const policy of original)
              await client.query(
                `ALTER POLICY ${quote(policy.policyname)} ON ${quote(table)} WITH CHECK (true)`,
              );
            const changed = (
              await client.query(
                `SELECT policyname,permissive,roles::text,cmd,qual,with_check
                 FROM pg_policies WHERE schemaname=$1 AND tablename=$2 ORDER BY policyname`,
                [fixture.schema, table],
              )
            ).rows;
            expect(changed).toEqual(original.map((policy) => ({ ...policy, with_check: 'true' })));
          }
          const tenants = [randomUUID(), randomUUID()];
          for (const [index, tenant] of tenants.entries())
            await seed(
              client,
              matrixSteps(tenant, index + 1).find((step) => step.table === 'tenants')!,
            );
          const candidate = matrixSteps(tenants[0]!, 1).find((step) => step.table === table)!;
          const plain = insertStep(candidate);
          const returning = insertStep(candidate, true);
          expect(await probe(client, tenants[0]!, plain.text, plain.values)).toEqual({
            count: 1,
            code: undefined,
          });
          expect(await probe(client, tenants[1]!, plain.text, plain.values)).toEqual(
            permissiveCheck ? { count: 1, code: undefined } : { count: null, code: '42501' },
          );
          // The old INSERT RETURNING probe still rejects under the weakened
          // write check. This proves why it cannot stand in for plain INSERT.
          expect(await probe(client, tenants[1]!, returning.text, returning.values)).toEqual({
            count: null,
            code: '42501',
          });
          const unassigned = insertStep({
            ...candidate,
            row: { ...candidate.row, tenant_id: null },
          });
          expect(await probe(client, tenants[1]!, unassigned.text, unassigned.values)).toEqual(
            permissiveCheck ? { count: 1, code: undefined } : { count: null, code: '42501' },
          );
          await seed(client, candidate);
          const select = `SELECT * FROM ${quote(table)} WHERE id=$1`;
          expect(await probe(client, tenants[0]!, select, [candidate.row['id']])).toEqual({
            count: 1,
            code: undefined,
          });
          expect(await probe(client, tenants[1]!, select, [candidate.row['id']])).toEqual({
            count: 0,
            code: undefined,
          });
        });
        expect(await definitions(), `${table} rollback restores both policy definitions`).toEqual(
          original,
        );
      }
    },
  );

  it.each(['payment_provider_events', 'reconciliation_records'])(
    '%s quarantines unassigned ingestion rows',
    async (table) => {
      await transaction(async (client) => {
        const tenant = randomUUID();
        const steps = matrixSteps(tenant, 1);
        await seed(
          client,
          steps.find((step) => step.table === 'tenants')!,
        );
        const original = steps.find((step) => step.table === table)!;
        const step = { ...original, row: { ...original.row, tenant_id: null } };
        const query = insertStep(step);
        expect(await probe(client, tenant, query.text, query.values)).toEqual({
          count: null,
          code: '42501',
        });
        await seed(client, step);
        for (const statement of [
          `SELECT * FROM ${quote(table)} WHERE tenant_id IS NULL`,
          `UPDATE ${quote(table)} SET tenant_id=tenant_id WHERE tenant_id IS NULL RETURNING *`,
          `DELETE FROM ${quote(table)} WHERE tenant_id IS NULL RETURNING *`,
        ])
          expect(await probe(client, tenant, statement)).toEqual({ count: 0, code: undefined });
      });
    },
  );
});
