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
  agent_manifest_retention: 'Global usage markers for catalog versions, with no tenant access.',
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
  'developer_review_credentials',
  'subscription_connector_configurations',
  'subscription_terms_reviews',
  'subscription_operator_authorizations',
  'subscription_connector_activations',
  'evidence_upload_admission_roles',
  'evidence_upload_approvals',
  'evidence_upload_receipts',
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
    'planner_scope_drafts',
    'planner_scope_requirements',
    'planner_scope_recommendations',
    'planner_scope_verifier_checks',
    'planner_scope_posts',
    'planner_attempts',
    'planner_comment_fences',
    'planner_delivery_observations',
    'planner_dry_run_authorizations',
    'planner_ignored_deliveries',
    'planner_send_resolutions',
    'planner_interviews',
    'planner_interview_engagements',
    'planner_interview_rounds',
    'planner_interview_questions',
    'planner_interview_options',
    'planner_interview_round_seals',
    'planner_interview_completions',
    'planner_interview_observations',
    'planner_interview_answers',
    'planner_manifests',
    'planner_plan_items',
    'planner_manifest_seals',
    'planner_plan_approvals',
    'planner_write_receipts',
    'planner_write_receipt_items',
    'planner_write_receipt_completions',
  ].map((name): [string, string] => [name, 'P0001']),
  ...[
    'context_snapshots',
    'shared_context_artifacts',
    'tool_executions',
    'model_invocation_lineage',
    'review_execution_evidence',
    'review_transport_outcomes',
    'review_draft_cancellations',
    'review_run_change_areas',
    'review_run_file_analysis',
    'review_run_routing',
    'review_unit_quotes',
    'credit_ledger_entries',
    'webhook_workflow_receipts',
    'provider_connection_versions',
    'model_registry_versions',
    'model_probe_receipts',
    'allowed_model_pool_versions',
    'allowed_model_pool_members',
    'model_fallback_list_versions',
    'model_fallback_list_members',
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
  context_snapshots: '23514',
  model_invocation_lineage: '23514',
  member_roles: '23503',
  usage_reservations: '23503',
  usage_events: '23503',
  usage_settlements: '23503',
  consensus_decisions: 'P0001',
  planner_send_resolutions: 'P0001',
  planner_interview_rounds: 'P0001',
  planner_interview_round_seals: 'P0001',
  planner_interview_observations: 'P0001',
  planner_interview_answers: 'P0001',
  planner_manifests: 'P0001',
  planner_manifest_seals: 'P0001',
  planner_plan_approvals: 'P0001',
  planner_write_receipts: 'P0001',
  planner_write_receipt_items: 'P0001',
  planner_write_receipt_completions: 'P0001',
  // A foreign scope seal cannot read the immutable tenant preview it must match.
  planner_scope_posts: 'P0001',
  eval_results: '23514',
};
// AFTER INSERT guards are reached only after the target's own WITH CHECK.
// Disabling that target alone leaves these child/parent policies enforced.
const afterInsertGuards: Record<string, string> = {
  tenants: '42501',
  model_invocations: '23503',
};
function assertAfterInsertGuard(error: unknown, table: string, step: MatrixStep) {
  const failure = error as { code?: string; message?: string; where?: string };
  if (table === 'tenants') {
    expect({ code: failure.code, message: failure.message }).toEqual({
      code: '42501',
      message: 'new row violates row-level security policy for table "roles"',
    });
    expect(failure.where).toContain('seed_tenant_roles()');
  } else {
    expect(table).toBe('model_invocations');
    expect({ code: failure.code, message: failure.message }).toEqual({
      code: '23503',
      message: `usage event reservation ${String(step.row['reservation_id'])} does not exist for tenant ${String(step.row['tenant_id'])}`,
    });
    expect(failure.where).toContain('reserve_ledger_usage_open()');
    expect(failure.where).toContain('record_model_invocation_usage()');
  }
}
function controlError(table: string, operation: 'UPDATE' | 'DELETE'): string | undefined {
  if (operatorOnly.has(table) && (table !== 'installations' || operation === 'DELETE'))
    return '42501';
  if (immutable.has(table)) return immutable.get(table);
  // 0048 retention: reconciliation claims reject every UPDATE/DELETE; payment
  // events reject DELETE, while this no-op UPDATE of a received row is allowed.
  if (table === 'reconciliation_records') return '23514';
  if (operation === 'DELETE' && table === 'payment_provider_events') return '23514';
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
  const stagedTables = new Set([
    'planner_manifests',
    'planner_plan_items',
    'planner_manifest_seals',
    'planner_plan_approvals',
    'planner_write_receipts',
    'planner_write_receipt_items',
    'planner_write_receipt_completions',
  ]);
  let stagedOrdinal = 10000;
  async function stagePrerequisites(scenarios: MatrixStep[][], end: number) {
    const client = await fixture.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path=${quote(fixture.schema)},public,pg_catalog`);
      for (let i = 0; i < end; i++) {
        for (const scenario of scenarios) await seed(client, scenario[i]!);
        if (
          ['planner_scope_posts', 'planner_manifest_seals', 'planner_plan_approvals'].includes(
            scenarios[0]![i]!.table,
          )
        ) {
          await client.query('COMMIT');
          await client.query('BEGIN');
          await client.query(`SET LOCAL search_path=${quote(fixture.schema)},public,pg_catalog`);
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  async function probe(
    client: PoolClient,
    tenant: string,
    text: string,
    values: unknown[] = [],
    inspectError?: (error: unknown) => void,
  ) {
    await client.query('SAVEPOINT probe');
    try {
      await client.query(`SET LOCAL ROLE ${role}`);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      const result = await client.query(text, values);
      return { count: result.rowCount, code: undefined };
    } catch (error) {
      inspectError?.(error);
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
    expect(inventory.find((t) => t.name === 'review_run_file_analysis')?.keys).toEqual([
      'tenant_id',
      'review_run_id',
    ]);
    expect(inventory.find((t) => t.name === 'review_run_routing')?.keys).toEqual([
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
        const tenants = [randomUUID(), randomUUID()];
        const scenarios = tenants.map((tenant) => matrixSteps(tenant, stagedOrdinal++));
        const index = scenarios[0]!.findIndex((step) => step.table === table);
        if (stagedTables.has(table)) await stagePrerequisites(scenarios, index);
        await transaction(async (client) => {
          // Change the owned counterfactual before seeding rows: PostgreSQL rejects
          // ALTER TABLE while their deferred constraint-trigger events are pending.
          // Each mode uses the same graph and controls; rollback restores flags/data.
          if (missingRls)
            await client.query(`ALTER TABLE ${quote(table)} DISABLE ROW LEVEL SECURITY`);
          if (!stagedTables.has(table)) {
            for (let i = 0; i < index; i++)
              for (const scenario of scenarios) await seed(client, scenario[i]!);
          }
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
              missingRls && afterInsertGuards[table]
                ? (error) => assertAfterInsertGuard(error, table, step)
                : undefined,
            );
            const insertGuard = operatorOnly.has(table)
              ? '42501'
              : (parentHidden[table] ?? afterInsertGuards[table]);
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

  it.each([
    {
      table: 'context_snapshots',
      parents: ['review_runs', 'pull_requests', 'commit_snapshots'],
      message: 'context run identity unavailable or changed',
    },
    {
      table: 'model_invocation_lineage',
      parents: ['model_invocations', 'usage_events', 'usage_reservations'],
      message: 'lineage invocation unavailable or changed',
    },
    {
      table: 'planner_interview_rounds',
      parents: ['planner_interviews'],
      message: 'invalid interview round number',
    },
    {
      table: 'planner_interview_round_seals',
      parents: [
        'planner_interview_rounds',
        'planner_interview_questions',
        'planner_interview_options',
      ],
      message: 'interview round requires questions and options',
    },
    {
      table: 'planner_interview_observations',
      parents: ['planner_comment_fences', 'planner_interviews', 'planner_interview_rounds'],
      message: 'interview observation fence mismatch',
    },
    {
      table: 'planner_interview_answers',
      parents: ['planner_interview_observations'],
      message: 'accepted interview observation required',
    },
  ])(
    '$table distinguishes parent RLS from its own insert policy',
    async ({ table, parents, message }) => {
      // Test each mode in a rolled-back transaction. Parent trigger reads can
      // reject before the target's WITH CHECK, so selectively remove those parent
      // policies and finally the target policy to prove the target is effective.
      for (const mode of ['all-active', 'parents-disabled', 'target-disabled'] as const) {
        await transaction(async (client) => {
          if (mode !== 'all-active') {
            for (const parent of parents)
              await client.query(`ALTER TABLE ${quote(parent)} DISABLE ROW LEVEL SECURITY`);
          }
          if (mode === 'target-disabled')
            await client.query(`ALTER TABLE ${quote(table)} DISABLE ROW LEVEL SECURITY`);
          const owner = randomUUID();
          const foreign = randomUUID();
          const steps = matrixSteps(owner, 1);
          const index = steps.findIndex((step) => step.table === table);
          expect(index).toBeGreaterThan(0);
          await seed(client, matrixSteps(foreign, 2)[0]!);
          for (const step of steps.slice(0, index)) await seed(client, step);
          const candidate = insertStep(steps[index]!);
          expect(await probe(client, owner, candidate.text, candidate.values)).toEqual({
            count: 1,
            code: undefined,
          });
          const result = await probe(client, foreign, candidate.text, candidate.values, (error) => {
            const failure = error as { code?: string; message?: string };
            if (mode === 'all-active')
              expect(failure).toMatchObject({ code: parentHidden[table], message });
            if (mode === 'parents-disabled')
              expect(failure).toMatchObject({
                code: '42501',
                message: `new row violates row-level security policy for table "${table}"`,
              });
          });
          expect(result).toEqual(
            mode === 'all-active'
              ? { count: null, code: parentHidden[table] }
              : mode === 'parents-disabled'
                ? { count: null, code: '42501' }
                : { count: 1, code: undefined },
          );
        });
      }
    },
    30_000,
  );

  it.each([
    { table: 'planner_manifests', parents: ['planner_scope_posts'] },
    { table: 'planner_manifest_seals', parents: ['planner_plan_items'] },
    { table: 'planner_plan_approvals', parents: ['planner_manifest_seals'] },
    { table: 'planner_write_receipts', parents: ['planner_plan_approvals'] },
    { table: 'planner_write_receipt_items', parents: ['planner_plan_items'] },
    {
      table: 'planner_write_receipt_completions',
      parents: ['planner_write_receipts', 'planner_plan_items', 'planner_write_receipt_items'],
    },
  ])(
    '$table isolates its insert policy from parent visibility',
    async ({ table, parents }) => {
      for (const mode of ['all-active', 'parents-disabled', 'target-disabled'] as const) {
        const tenants = [randomUUID(), randomUUID()];
        const scenarios = tenants.map((tenant) => matrixSteps(tenant, stagedOrdinal++));
        const index = scenarios[0]!.findIndex((step) => step.table === table);
        await stagePrerequisites(scenarios, index);
        await transaction(async (client) => {
          if (mode !== 'all-active') {
            for (const parent of parents)
              await client.query(`ALTER TABLE ${quote(parent)} DISABLE ROW LEVEL SECURITY`);
          }
          if (mode === 'target-disabled')
            await client.query(`ALTER TABLE ${quote(table)} DISABLE ROW LEVEL SECURITY`);
          for (let direction = 0; direction < 2; direction++) {
            const candidate = insertStep(scenarios[direction]![index]!);
            expect(
              await probe(client, tenants[direction]!, candidate.text, candidate.values),
            ).toEqual({
              count: 1,
              code: undefined,
            });
            expect(
              await probe(client, tenants[1 - direction]!, candidate.text, candidate.values),
            ).toEqual(
              mode === 'all-active'
                ? { count: null, code: 'P0001' }
                : mode === 'parents-disabled'
                  ? { count: null, code: '42501' }
                  : { count: 1, code: undefined },
            );
          }
        });
      }
    },
    30_000,
  );

  it('validates the complete synthetic graphs including deferred billing and pool constraints', async () => {
    const scenarios = [randomUUID(), randomUUID()].map((tenant) =>
      matrixSteps(tenant, stagedOrdinal++),
    );
    await stagePrerequisites(scenarios, scenarios[0]!.length);
    await transaction(async (client) => {
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    });
  }, 30_000);

  it.each(['tenants', 'model_invocations'])(
    '%s AFTER INSERT sensitivity identifies the remaining child guards',
    async (table) => {
      const guardedTables =
        table === 'tenants'
          ? ['tenants', 'roles']
          : ['model_invocations', 'usage_reservations', 'usage_events'];
      const flags = async () =>
        (
          await fixture.admin.query(
            `SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity
             FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
             WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) ORDER BY c.relname`,
            [fixture.schema, guardedTables],
          )
        ).rows;
      const original = await flags();
      expect(original).toHaveLength(guardedTables.length);
      for (let disabled = 1; disabled <= guardedTables.length; disabled++) {
        await transaction(async (client) => {
          for (const relation of guardedTables.slice(0, disabled))
            await client.query(`ALTER TABLE ${quote(relation)} DISABLE ROW LEVEL SECURITY`);
          const owner = randomUUID();
          const foreign = randomUUID();
          const steps = matrixSteps(owner, 1);
          const target = steps.findIndex((step) => step.table === table);
          await seed(client, matrixSteps(foreign, 2)[0]!);
          for (const step of steps.slice(0, target)) await seed(client, step);
          const candidate = steps[target]!;
          const insert = insertStep(candidate);
          if (disabled < guardedTables.length) {
            const code = disabled === 1 ? afterInsertGuards[table] : '42501';
            expect(
              await probe(client, foreign, insert.text, insert.values, (error) => {
                if (disabled === 1) assertAfterInsertGuard(error, table, candidate);
                else {
                  const failure = error as { message?: string; where?: string };
                  expect(failure.message).toBe(
                    'new row violates row-level security policy for table "usage_events"',
                  );
                  expect(failure.where).toContain('record_model_invocation_usage()');
                }
              }),
            ).toEqual({ count: null, code });
          } else {
            // All named RLS dependencies are now absent, but every trigger and
            // constraint remains active. The same foreign plain INSERT succeeds.
            await client.query(`SET LOCAL ROLE ${role}`);
            await client.query("SELECT set_config('app.tenant_id',$1,true)", [foreign]);
            expect((await client.query(insert)).rowCount).toBe(1);
            await client.query('RESET ROLE');
            if (table === 'tenants') {
              expect(
                (
                  await client.query('SELECT key FROM roles WHERE tenant_id=$1 ORDER BY key', [
                    owner,
                  ])
                ).rows,
              ).toEqual(
                [
                  'billing_admin',
                  'contributor_reviewer',
                  'org_owner_admin',
                  'plan_approver',
                  'platform_operator',
                  'read_only_observer',
                  'repo_admin',
                ].map((key) => ({ key })),
              );
            } else {
              expect(
                (
                  await client.query(
                    `SELECT tenant_id,reservation_id,details->>'invocation_id' AS invocation_id
                     FROM usage_events WHERE idempotency_key=$1`,
                    [`model-invocation:${String(candidate.row['id'])}`],
                  )
                ).rows,
              ).toEqual([
                {
                  tenant_id: owner,
                  reservation_id: candidate.row['reservation_id'],
                  invocation_id: candidate.row['id'],
                },
              ]);
            }
          }
        });
        expect(await flags(), `${table} rollback restores every dependent RLS flag`).toEqual(
          original,
        );
      }
    },
    30_000,
  );

  it.each(['payment_provider_events', 'reconciliation_records'])(
    '%s INSERT probes detect permissive write checks even when SELECT remains isolated',
    async (table) => {
      const definitions = async (client?: PoolClient) =>
        (
          await (client ?? fixture.admin).query<{
            policyname: string;
            permissive: boolean;
            roles: string;
            cmd: string;
            qual: string | null;
            with_check: string | null;
            unrestricted: boolean;
          }>(
            // Raw expression trees retain referenced OIDs and do not change
            // merely because a session search_path changes pretty-printing.
            `SELECT p.polname AS policyname,p.polpermissive AS permissive,
                    p.polroles::text AS roles,p.polcmd AS cmd,p.polqual::text AS qual,
                    p.polwithcheck::text AS with_check,
                    pg_catalog.pg_get_expr(p.polwithcheck,p.polrelid)='true' AS unrestricted
             FROM pg_catalog.pg_policy p
             JOIN pg_catalog.pg_class c ON c.oid=p.polrelid
             JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
             WHERE n.nspname=$1 AND c.relname=$2 ORDER BY p.polname`,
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
            const changed = await definitions(client);
            expect(changed).toHaveLength(original.length);
            for (const [index, policy] of changed.entries()) {
              expect(policy.unrestricted).toBe(true);
              expect(policy.with_check).not.toBe(original[index]!.with_check);
              expect({ ...policy, with_check: null, unrestricted: false }).toEqual({
                ...original[index],
                with_check: null,
                unrestricted: false,
              });
            }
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
