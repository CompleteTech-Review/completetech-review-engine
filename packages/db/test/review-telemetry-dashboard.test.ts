import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/index.js';
import { openTenantDatabase } from '../src/tenant-database.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const connectionString = process.env['DATABASE_URL'];
const migrationsDirectory = fileURLToPath(new URL('../migrations', import.meta.url));
const hasDatabase = typeof connectionString === 'string' && connectionString.length > 0;
const databaseTestsRequired = Boolean(process.env['DB_TESTS_REQUIRED']);
const schema = `dashboard_${Math.random().toString(36).slice(2, 10)}`;
const dashboardPath = fileURLToPath(
  new URL('../../../infra/observability/dashboards/review-operations.json', import.meta.url),
);
const runbookPath = fileURLToPath(
  new URL('../../../docs/operations/review-telemetry-dashboard.md', import.meta.url),
);
const operationsReadmePath = fileURLToPath(
  new URL('../../../docs/operations/README.md', import.meta.url),
);

if (databaseTestsRequired && !hasDatabase) {
  throw new Error(
    'DB_TESTS_REQUIRED is set but DATABASE_URL is missing: dashboard tests must not be skipped',
  );
}

interface DashboardTarget {
  readonly datasource?: { readonly type?: string; readonly uid?: string };
  readonly rawSql?: string;
}

interface DashboardPanel {
  readonly id: number;
  readonly title: string;
  readonly datasource?: { readonly type?: string; readonly uid?: string };
  readonly targets?: readonly DashboardTarget[];
}

interface Dashboard {
  readonly uid: string;
  readonly title: string;
  readonly links?: readonly { readonly title: string; readonly url: string }[];
  readonly panels: readonly DashboardPanel[];
  readonly templating?: {
    readonly list?: readonly {
      readonly name: string;
      readonly type: string;
      readonly query?: string;
    }[];
  };
}

const provisionerPath = fileURLToPath(
  new URL('../../../infra/observability/provision-telemetry-reader.sql', import.meta.url),
);
const execute = promisify(execFile);
const readerRole = `ctr_dashboard_${randomUUID().replaceAll('-', '')}`;
const readerPassword = randomUUID();

const dashboard = JSON.parse(readFileSync(dashboardPath, 'utf8')) as Dashboard;
const runbook = readFileSync(runbookPath, 'utf8');
const operationsReadme = readFileSync(operationsReadmePath, 'utf8');

async function provisionReader(
  role: string,
  tenantId: string,
  targetSchema: string,
  databaseUrl: string = connectionString!,
): Promise<void> {
  const binary = process.env['CTR_TEST_PG_BINDIR'];
  const adminUrl = new URL(databaseUrl);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
  Object.assign(env, {
    PGHOST: adminUrl.searchParams.get('host') ?? adminUrl.hostname,
    PGPORT: adminUrl.searchParams.get('port') ?? (adminUrl.port || '5432'),
    PGUSER: decodeURIComponent(adminUrl.username),
    PGPASSWORD: decodeURIComponent(adminUrl.password),
    PGDATABASE: decodeURIComponent(adminUrl.pathname.slice(1)),
    PGSSLMODE: adminUrl.searchParams.get('sslmode') ?? 'prefer',
  });
  try {
    await execute(
      binary ? join(binary, 'psql') : 'psql',
      [
        '--no-psqlrc',
        '--set',
        `database_schema=${targetSchema}`,
        '--set',
        `dashboard_role=${role}`,
        '--set',
        `tenant_id=${tenantId}`,
        '--file',
        provisionerPath,
      ],
      { timeout: 10000, env },
    );
  } catch {
    // Never include subprocess diagnostics or credential-bearing environment.
    throw new Error('Telemetry reader provisioning failed');
  }
}

function tenantVariableSql(): string {
  const query = dashboard.templating?.list?.find((variable) => variable.name === 'tenant')?.query;
  if (!query) throw new Error('dashboard tenant variable has no query');
  return query;
}

function panelSql(title: string): string {
  const panel = dashboard.panels.find((candidate) => candidate.title === title);
  const rawSql = panel?.targets?.[0]?.rawSql;
  if (rawSql === undefined) {
    throw new Error(`dashboard panel ${title} has no SQL target`);
  }
  return rawSql;
}

describe('review operations dashboard definition', () => {
  it('defines tenant-scoped queue, agent-failure and false-positive panels', () => {
    expect(dashboard.uid).toBe('review-operations');
    expect(dashboard.title).toContain('Review operations');

    const titles = dashboard.panels.map((panel) => panel.title);
    expect(titles).toEqual(['Queue depth and status', 'Agent failure rate', 'False-positive rate']);

    for (const panel of dashboard.panels) {
      expect(panel.datasource?.uid).toBe('${DS_POSTGRES}');
      expect(panel.targets).toHaveLength(1);
      expect(panel.targets?.[0]?.datasource?.uid).toBe('${DS_POSTGRES}');
      expect(panel.targets?.[0]?.rawSql).toContain('${tenant:sqlstring}');
    }

    expect(panelSql('Queue depth and status')).toContain('review_runs');
    expect(panelSql('Queue depth and status')).toContain('tenants');
    expect(panelSql('Agent failure rate')).toContain('review_run_agents');
    expect(panelSql('Agent failure rate')).toContain('am.key AS agent');
    expect(panelSql('Agent failure rate')).toContain('GROUP BY am.key, ra.stage');
    expect(panelSql('False-positive rate')).toContain('feedback_signals');
    expect(panelSql('False-positive rate')).toContain('findings');

    expect(dashboard.templating?.list?.map((variable) => variable.name)).toEqual([
      'DS_POSTGRES',
      'tenant',
    ]);
    expect(dashboard.templating?.list?.[1]?.type).toBe('query');
  });

  it.each(['first-review-alert-runbook.md', 'webhook-queue.md'])(
    'links the review dashboard guide from %s',
    (name) => {
      const guide = readFileSync(
        new URL(`../../../docs/operations/${name}`, import.meta.url),
        'utf8',
      );
      expect(guide).toContain('](review-telemetry-dashboard.md)');
    },
  );

  it('is linked from the operations runbook and dashboard', () => {
    expect(runbook).toContain('review-operations.json');
    expect(runbook).toContain('#720');
    expect(runbook).toContain('Queue depth and status');
    expect(runbook).toContain('Agent failure rate');
    expect(runbook).toContain('False-positive rate');
    expect(operationsReadme).toContain('review-telemetry-dashboard.md');
    expect(
      dashboard.links?.some((link) =>
        link.url.endsWith('/docs/operations/review-telemetry-dashboard.md'),
      ),
    ).toBe(true);
  });
});

describe.skipIf(!hasDatabase)('review operations dashboard SQL', () => {
  let pool: Pool | undefined;
  let reader: Pool | undefined;

  beforeAll(async () => {
    pool = new Pool({ connectionString, max: 1 });
    await pool.query(`CREATE SCHEMA "${schema}"`);
    await runMigrations(pool, { directory: migrationsDirectory, schema });
    // Dashboard SQL uses unqualified names; set the session explicitly.
    await pool.query(`SET search_path TO "${schema}", public`);
  }, 30_000);

  afterAll(async () => {
    await reader?.end();
    if (pool !== undefined) {
      for (const role of [readerRole, `${readerRole}_bad`, `${readerRole}_empty`]) {
        const exists = await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
        if (exists.rowCount === 0) continue;
        for (const table of [
          'tenants',
          'review_runs',
          'review_run_agents',
          'findings',
          'feedback_signals',
        ]) {
          await pool.query(`DROP POLICY IF EXISTS "${role}" ON "${schema}"."${table}"`);
        }
        await pool.query(`DROP OWNED BY "${role}"`);
        await pool.query(`DROP ROLE "${role}"`);
      }
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await pool.end();
    }
  });

  it('executes every panel query against the final schema', async () => {
    const seed = async (slug: string, githubId: number): Promise<{ tenantId: string }> => {
      const tenant = await pool!.query<{ id: string }>(
        `INSERT INTO "${schema}".tenants (slug, name)
       VALUES ($1, 'Dashboard tenant') RETURNING id`,
        [slug],
      );
      const tenantId = tenant.rows[0]?.id ?? '';
      const organization = await pool!.query<{ id: string }>(
        `INSERT INTO "${schema}".organizations (tenant_id, github_org_id, login)
       VALUES ($1, $2, 'dashboard-org') RETURNING id`,
        [tenantId, githubId],
      );
      const organizationId = organization.rows[0]?.id ?? '';
      const installation = await pool!.query<{ id: string }>(
        `INSERT INTO "${schema}".installations
         (tenant_id, organization_id, github_installation_id, app_slug)
       VALUES ($1, $2, $3, 'completetech-review') RETURNING id`,
        [tenantId, organizationId, githubId],
      );
      const installationId = installation.rows[0]?.id ?? '';
      const repository = await pool!.query<{ id: string }>(
        `INSERT INTO "${schema}".repositories
         (tenant_id, organization_id, installation_id, github_repo_id, full_name)
       VALUES ($1, $2, $3, $4, 'dashboard/repo') RETURNING id`,
        [tenantId, organizationId, installationId, githubId],
      );
      const repositoryId = repository.rows[0]?.id ?? '';
      const pullRequest = await pool!.query<{ id: string }>(
        `INSERT INTO "${schema}".pull_requests
         (tenant_id, repository_id, github_pr_number, title, author_login, base_ref, head_ref, state)
       VALUES ($1, $2, 1, 'Dashboard PR', 'author', 'main', 'feature', 'open') RETURNING id`,
        [tenantId, repositoryId],
      );
      const pullRequestId = pullRequest.rows[0]?.id ?? '';
      const headSha = 'a'.repeat(40);
      const snapshot = await pool!.query<{ id: string }>(
        `INSERT INTO "${schema}".commit_snapshots
         (tenant_id, repository_id, pull_request_id, head_sha, base_sha, files)
       VALUES ($1, $2, $3, $4, $5, '[]'::jsonb) RETURNING id`,
        [tenantId, repositoryId, pullRequestId, headSha, 'b'.repeat(40)],
      );
      const commitSnapshotId = snapshot.rows[0]?.id ?? '';

      const reviewRun = async (status: string, idempotencyKey: string): Promise<string> => {
        const result = await pool!.query<{ id: string }>(
          `INSERT INTO "${schema}".review_runs
           (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha, status,
            idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [
            tenantId,
            repositoryId,
            pullRequestId,
            commitSnapshotId,
            headSha,
            status,
            idempotencyKey,
          ],
        );
        return result.rows[0]?.id ?? '';
      };
      const queuedRunId = await reviewRun('queued', 'dashboard-queued');
      const runningRunId = await reviewRun('running', 'dashboard-running');
      const completedRunId = await reviewRun('completed', 'dashboard-completed');

      const manifests = await pool!.query<{ id: string; version: string }>(
        `INSERT INTO "${schema}".agent_manifests
         (key, version, name, document, checksum, created_by)
       VALUES ($2, '1.0.0', 'Security reviewer', '{}'::jsonb, $1, 'test'),
              ($2, '2.0.0', 'Security reviewer', '{}'::jsonb, $3, 'test')
       RETURNING id, version`,
        [
          'a'.repeat(64),
          slug === 'dashboard-tenant' ? 'security-reviewer' : 'other-reviewer',
          'b'.repeat(64),
        ],
      );
      const manifestId = manifests.rows.find((row) => row.version === '1.0.0')?.id ?? '';
      const completedManifestId = manifests.rows.find((row) => row.version === '2.0.0')?.id ?? '';

      const reviewRunAgent = async (
        reviewRunId: string,
        status: string,
        agentManifestId: string,
      ): Promise<string> => {
        const result = await pool!.query<{ id: string }>(
          `INSERT INTO "${schema}".review_run_agents
           (tenant_id, review_run_id, agent_manifest_id, stage, status)
         VALUES ($1, $2, $3, 'review', $4) RETURNING id`,
          [tenantId, reviewRunId, agentManifestId, status],
        );
        return result.rows[0]?.id ?? '';
      };
      const failedAgentId = await reviewRunAgent(runningRunId, 'failed', manifestId);
      const completedAgentId = await reviewRunAgent(
        completedRunId,
        'completed',
        completedManifestId,
      );

      const finding = async (fingerprint: string, title: string): Promise<string> => {
        const result = await pool!.query<{ finding_id: string }>(
          `WITH inserted AS (
           INSERT INTO "${schema}".findings
             (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
              title, body, severity, evidence_level, confidence, file_path, line, head_sha)
           VALUES ($1, $2, $3, $4, $5, $6, 'Dashboard finding body.', 'high',
                   'static_tool', 0.9, 'src/index.ts', 1, $7)
           RETURNING id, tenant_id
         )
         INSERT INTO "${schema}".finding_evidence
           (tenant_id, finding_id, source, evidence_level, evidence_tier, summary)
         SELECT tenant_id, id, 'static_tool', 'static_tool', 0, 'Dashboard evidence'
         FROM inserted
         RETURNING finding_id`,
          [
            tenantId,
            completedRunId,
            completedAgentId,
            completedManifestId,
            fingerprint,
            title,
            headSha,
          ],
        );
        return result.rows[0]?.finding_id ?? '';
      };
      const falsePositiveFindingId = await finding('dashboard-fp-1', 'False-positive finding');
      await finding('dashboard-fp-2', 'True finding');

      await pool!.query(
        `INSERT INTO "${schema}".feedback_signals
         (tenant_id, review_run_id, finding_id, signal, actor_type, actor_id, idempotency_key)
       VALUES ($1, $2, $3, 'false_positive', 'user', 'reviewer', 'dashboard-feedback-1')`,
        [tenantId, completedRunId, falsePositiveFindingId],
      );

      expect(queuedRunId).not.toBe('');
      expect(runningRunId).not.toBe('');
      expect(failedAgentId).not.toBe('');
      expect(completedAgentId).not.toBe('');

      return { tenantId };
    };
    const { tenantId } = await seed('dashboard-tenant', 9201);
    const { tenantId: otherId } = await seed('other-tenant', 9202);

    // Exercise the shipped provisioning command and an actual restricted LOGIN,
    // rather than certifying dashboard SQL only with migration-owner privileges.
    await provisionReader(readerRole, tenantId, schema);
    await pool!.query(`ALTER ROLE "${readerRole}" PASSWORD '${readerPassword}'`);
    const readerUrl = new URL(connectionString!);
    readerUrl.username = readerRole;
    readerUrl.password = readerPassword;
    reader = new Pool({ connectionString: readerUrl.toString(), max: 1 });
    const identity = await reader.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    expect(identity.rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    expect((await reader.query(tenantVariableSql())).rows).toEqual([{ slug: 'dashboard-tenant' }]);

    const replaceTenant = (sql: string): string =>
      sql.replaceAll('${tenant:sqlstring}', "'dashboard-tenant'");

    const queue = await reader.query<{ status: string; reviews: string }>(
      replaceTenant(panelSql('Queue depth and status')),
    );
    expect(queue.rows.map((row) => [row.status, Number(row.reviews)])).toEqual([
      ['queued', 1],
      ['running', 1],
    ]);

    const agent = await reader.query<{
      agent: string;
      stage: string;
      failures: string;
      runs: string;
      failure_rate: string;
    }>(replaceTenant(panelSql('Agent failure rate')));
    expect(agent.rows).toHaveLength(1);
    expect(agent.rows[0]).toMatchObject({
      agent: 'security-reviewer',
      stage: 'review',
      failures: '1',
      runs: '2',
    });
    expect(Number(agent.rows[0]?.failure_rate)).toBe(0.5);

    const falsePositive = await reader.query<{
      false_positive_findings: string;
      findings: string;
      false_positive_rate: string;
    }>(replaceTenant(panelSql('False-positive rate')));
    expect(falsePositive.rows[0]).toMatchObject({
      false_positive_findings: '1',
      findings: '2',
    });
    expect(Number(falsePositive.rows[0]?.false_positive_rate)).toBe(0.5);

    // A valid tenant with no operational data still has an explicit zero aggregate.
    const emptyTenant = await pool!.query<{ id: string }>(
      `INSERT INTO "${schema}".tenants (slug, name) VALUES ('empty-tenant', 'Empty') RETURNING id`,
    );
    const emptyRole = `${readerRole}_empty`;
    await provisionReader(emptyRole, emptyTenant.rows[0]!.id, schema);
    await pool!.query(`ALTER ROLE "${emptyRole}" PASSWORD '${readerPassword}'`);
    const emptyUrl = new URL(readerUrl);
    emptyUrl.username = emptyRole;
    const emptyReader = new Pool({ connectionString: emptyUrl.toString(), max: 1 });
    try {
      for (const title of ['Queue depth and status', 'Agent failure rate']) {
        const sql = panelSql(title).replaceAll('${tenant:sqlstring}', "'empty-tenant'");
        expect((await emptyReader.query(sql)).rows).toEqual([]);
      }
      const sql = panelSql('False-positive rate').replaceAll(
        '${tenant:sqlstring}',
        "'empty-tenant'",
      );
      const emptyAggregate = await emptyReader.query(sql);
      expect(emptyAggregate.rows).toHaveLength(1);
      expect(emptyAggregate.rows[0]).toMatchObject({ false_positive_findings: '0', findings: '0' });
      expect(Number(emptyAggregate.rows[0].false_positive_rate)).toBe(0);
    } finally {
      await emptyReader.end();
    }

    // Hold one actual LOGIN connection: arbitrary SQL cannot change the
    // administrator pin, including direct child reads without a tenants join.
    const client = await reader.connect();
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, false)", [otherId]);
      await client.query('SET search_path TO pg_temp, pg_catalog');
      for (const table of ['review_runs', 'review_run_agents', 'findings', 'feedback_signals']) {
        expect(
          (
            await pool!.query(`SELECT tenant_id FROM "${schema}"."${table}" WHERE tenant_id = $1`, [
              otherId,
            ])
          ).rowCount,
        ).toBeGreaterThan(0);
        expect(
          (
            await client.query(
              `SELECT tenant_id FROM "${schema}"."${table}" WHERE tenant_id = $1`,
              [otherId],
            )
          ).rows,
        ).toEqual([]);
      }
      expect(
        (await client.query(`SELECT id FROM "${schema}".tenants WHERE id = $1`, [otherId])).rows,
      ).toEqual([]);
      await client.query('SET row_security = off');
      await expect(
        client.query(`SELECT tenant_id FROM "${schema}".findings`),
      ).rejects.toMatchObject({ code: '42501' });
      await client.query('SET row_security = on');
      await client.query('RESET search_path');
      for (const title of ['Queue depth and status', 'Agent failure rate', 'False-positive rate']) {
        const sql = panelSql(title).replaceAll('${tenant:sqlstring}', "'other-tenant'");
        expect((await client.query(sql)).rows).toEqual([]);
      }
    } finally {
      client.release();
    }
    await reader.query("SELECT set_config('app.tenant_id', $1, false)", [tenantId]);
    await expect(reader.query('SELECT body FROM findings')).rejects.toMatchObject({
      code: '42501',
    });
    expect(
      (await reader.query('SELECT DISTINCT key FROM agent_manifests ORDER BY key')).rows,
    ).toEqual([{ key: 'other-reviewer' }, { key: 'security-reviewer' }]);
    for (const column of ['name', 'version', 'document', 'checksum', 'created_by', 'created_at']) {
      await expect(reader.query(`SELECT ${column} FROM agent_manifests`)).rejects.toMatchObject({
        code: '42501',
      });
    }
    expect(
      (
        await pool!.query(
          `SELECT has_table_privilege($1, $2, 'SELECT') AS table_select,
                  has_any_column_privilege($1, $2, 'SELECT') AS column_select`,
          [readerRole, `${schema}.agent_manifests`],
        )
      ).rows,
    ).toEqual([{ table_select: false, column_select: true }]);
    await expect(reader.query("UPDATE tenants SET slug = 'changed'")).rejects.toMatchObject({
      code: '25006',
    });
    await reader.query('SET default_transaction_read_only = off');
    await expect(reader.query("UPDATE tenants SET slug = 'changed'")).rejects.toMatchObject({
      code: '42501',
    });
    // The fixture owner can differ from the CI login. Ask PostgreSQL to quote its name.
    const owner = await pool!.query<{ identifier: string }>(
      'SELECT pg_catalog.quote_ident(current_user) AS identifier',
    );
    await expect(reader.query(`SET ROLE ${owner.rows[0]!.identifier}`)).rejects.toMatchObject({
      code: '42501',
    });
    // Errors discard Pool.query clients: a new connection still has the pinned
    // role defaults, independent of the old pooled connection's tenant setting.
    expect((await reader.query('SELECT slug FROM tenants')).rows).toEqual([
      { slug: 'dashboard-tenant' },
    ]);
    const checked = openTenantDatabase({ connectionString: readerUrl.toString(), schema });
    try {
      // This dedicated direct-SQL dashboard capability has a narrowly approved
      // global catalog grant. The general application tenant factory deliberately
      // refuses it rather than relaxing its no-global-table privilege boundary.
      let callbackRan = false;
      for (const requestedTenant of [tenantId, otherId]) {
        await expect(
          checked.transaction(requestedTenant, async () => {
            callbackRan = true;
          }),
        ).rejects.toMatchObject({ reason: 'unsafe_role' });
      }
      expect(callbackRan).toBe(false);
    } finally {
      await checked.close();
    }

    // PUBLIC grants are inherited even by a new role; fail the entire
    // provisioning transaction instead of silently exposing sensitive columns.
    const unsafeRole = `${readerRole}_bad`;
    await pool!.query(`GRANT SELECT (body) ON "${schema}".findings TO PUBLIC`);
    try {
      await expect(provisionReader(unsafeRole, tenantId, schema)).rejects.toThrow(
        'Telemetry reader provisioning failed',
      );
      expect(
        (await pool!.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [unsafeRole])).rows,
      ).toEqual([]);
    } finally {
      await pool!.query(`REVOKE SELECT (body) ON "${schema}".findings FROM PUBLIC`);
    }
  });
});

// Cluster-wide PUBLIC privilege changes must never touch the externally supplied
// CI/developer database: this suite owns its complete disposable cluster.
describe.skipIf(!process.env['DB_TESTS_REQUIRED'] && !process.env['CTR_FIXTURE_TESTS'])(
  'telemetry provisioning rejects deployment drift atomically',
  () => {
    let fixture: DisposablePostgres;
    let url: string;
    const tenantId = randomUUID();
    const role = `ctr_dashboard_drift_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
    beforeAll(async () => {
      fixture = await startDisposablePostgres();
      await runMigrations(fixture.admin, {
        directory: migrationsDirectory,
        schema: fixture.schema,
      });
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".tenants (id, slug, name) VALUES ($1, 'drift', 'Drift')`,
        [tenantId],
      );
      const parsed = new URL('postgresql://localhost/postgres');
      parsed.username = String(fixture.admin.options.user);
      if (fixture.admin.options.password) parsed.password = String(fixture.admin.options.password);
      parsed.searchParams.set('host', String(fixture.admin.options.host));
      parsed.searchParams.set('port', String(fixture.admin.options.port));
      url = parsed.toString();
    }, 30000);
    afterAll(async () => {
      await fixture?.close();
    });

    async function removeReader(): Promise<void> {
      const exists = await fixture.admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (!exists.rowCount) return;
      for (const name of [
        'tenants',
        'review_runs',
        'review_run_agents',
        'findings',
        'feedback_signals',
      ]) {
        await fixture.admin.query(
          `DROP POLICY IF EXISTS "${role}" ON "${fixture.schema}"."${name}"`,
        );
      }
      await fixture.admin.query(`DROP OWNED BY "${role}"`);
      await fixture.admin.query(`DROP ROLE "${role}"`);
    }

    it('provisions the safe deployment before testing rejected drift', async () => {
      // The catalog contains ordinary and TOAST relations as well as sequences.
      // A type-sensitive privilege function must not abort on those relations;
      // otherwise every negative drift case can pass for the wrong reason.
      try {
        await provisionReader(role, tenantId, fixture.schema, url);
        expect(
          (await fixture.admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount,
        ).toBe(1);
        expect(
          (await fixture.admin.query('SELECT 1 FROM pg_policy WHERE polname = $1', [role]))
            .rowCount,
        ).toBe(5);
      } finally {
        await removeReader();
      }
    });

    const driftCases = [
      'disabled RLS',
      'missing FORCE',
      'missing guard',
      'missing access policy',
      'widened guard',
      'database CREATE',
      'other schema CREATE',
      'sequence USAGE',
      'sequence UPDATE',
      'catalog view',
      'catalog materialized view',
      'catalog foreign table',
    ] as const;
    it.each(driftCases)('rejects %s without committing a reader or its policies', async (drift) => {
      const table = `"${fixture.schema}".findings`;
      const expected = `tenant_id = "${fixture.schema}".tenant_context_id()`;
      const sequence = `"${fixture.schema}".dashboard_ambient_sequence`;
      const apply: Record<(typeof driftCases)[number], string> = {
        'disabled RLS': `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`,
        'missing FORCE': `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`,
        'missing guard': `DROP POLICY ctr_tenant_guard ON ${table}`,
        'missing access policy': `DROP POLICY ctr_tenant_access ON ${table}`,
        'widened guard': `ALTER POLICY ctr_tenant_guard ON ${table} USING (true) WITH CHECK (true)`,
        'database CREATE': 'GRANT CREATE ON DATABASE postgres TO PUBLIC',
        'other schema CREATE': 'GRANT CREATE ON SCHEMA public TO PUBLIC',
        'sequence USAGE': `CREATE SEQUENCE ${sequence}; GRANT USAGE ON SEQUENCE ${sequence} TO PUBLIC`,
        'sequence UPDATE': `CREATE SEQUENCE ${sequence}; GRANT UPDATE ON SEQUENCE ${sequence} TO PUBLIC`,
        'catalog view': `ALTER TABLE "${fixture.schema}".agent_manifests RENAME TO dashboard_original_manifests; CREATE VIEW "${fixture.schema}".agent_manifests AS SELECT NULL::uuid AS id, NULL::text AS key WHERE false`,
        'catalog materialized view': `ALTER TABLE "${fixture.schema}".agent_manifests RENAME TO dashboard_original_manifests; CREATE MATERIALIZED VIEW "${fixture.schema}".agent_manifests AS SELECT NULL::uuid AS id, NULL::text AS key WHERE false`,
        'catalog foreign table': `ALTER TABLE "${fixture.schema}".agent_manifests RENAME TO dashboard_original_manifests; CREATE FOREIGN DATA WRAPPER dashboard_test_fdw; CREATE SERVER dashboard_test_server FOREIGN DATA WRAPPER dashboard_test_fdw; CREATE FOREIGN TABLE "${fixture.schema}".agent_manifests (id uuid, key text) SERVER dashboard_test_server`,
      };
      const restore: Record<(typeof driftCases)[number], string> = {
        'disabled RLS': `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
        'missing FORCE': `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`,
        'missing guard': `CREATE POLICY ctr_tenant_guard ON ${table} AS RESTRICTIVE FOR ALL TO PUBLIC USING (${expected}) WITH CHECK (${expected})`,
        'missing access policy': `CREATE POLICY ctr_tenant_access ON ${table} AS PERMISSIVE FOR ALL TO PUBLIC USING (${expected}) WITH CHECK (${expected})`,
        'widened guard': `ALTER POLICY ctr_tenant_guard ON ${table} USING (${expected}) WITH CHECK (${expected})`,
        'database CREATE': 'REVOKE CREATE ON DATABASE postgres FROM PUBLIC',
        'other schema CREATE': 'REVOKE CREATE ON SCHEMA public FROM PUBLIC',
        'sequence USAGE': `DROP SEQUENCE ${sequence}`,
        'sequence UPDATE': `DROP SEQUENCE ${sequence}`,
        'catalog view': `DROP VIEW "${fixture.schema}".agent_manifests; ALTER TABLE "${fixture.schema}".dashboard_original_manifests RENAME TO agent_manifests`,
        'catalog materialized view': `DROP MATERIALIZED VIEW "${fixture.schema}".agent_manifests; ALTER TABLE "${fixture.schema}".dashboard_original_manifests RENAME TO agent_manifests`,
        'catalog foreign table': `DROP FOREIGN TABLE "${fixture.schema}".agent_manifests; DROP SERVER dashboard_test_server; DROP FOREIGN DATA WRAPPER dashboard_test_fdw; ALTER TABLE "${fixture.schema}".dashboard_original_manifests RENAME TO agent_manifests`,
      };
      await fixture.admin.query(apply[drift]);
      try {
        await expect(provisionReader(role, tenantId, fixture.schema, url)).rejects.toThrow(
          'Telemetry reader provisioning failed',
        );
        expect(
          (await fixture.admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rows,
        ).toEqual([]);
        expect(
          (await fixture.admin.query('SELECT 1 FROM pg_policy WHERE polname = $1', [role])).rows,
        ).toEqual([]);
      } finally {
        await fixture.admin.query(restore[drift]);
        // A negative-control provisioner may unexpectedly succeed. Remove only
        // this fixture's role/policies so subsequent cases cannot pass merely
        // because CREATE ROLE rejects an existing name.
        await removeReader();
      }
    });
  },
);
