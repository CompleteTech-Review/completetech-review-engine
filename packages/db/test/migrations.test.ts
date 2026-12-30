import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PersistedLifecycleRowSchema,
  ROLE_CATALOG,
  ROLE_KEYS,
  reconstructFindingLifecycle,
} from '@ctr/core';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { discoverMigrations, MigrationError, runMigrations } from '../src/index.js';

const connectionString = process.env['DATABASE_URL'];
const migrationsDirectory = fileURLToPath(new URL('../migrations', import.meta.url));
const schema = `test_${Math.random().toString(36).slice(2, 10)}`;
const hasDatabase = typeof connectionString === 'string' && connectionString.length > 0;
// The dedicated database CI job sets DB_TESTS_REQUIRED so a missing DATABASE_URL
// fails loudly there instead of silently skipping the tests behind the required
// 'Database migrations' check. Every other environment keeps the graceful skip.
const databaseTestsRequired = Boolean(process.env['DB_TESTS_REQUIRED']);

if (databaseTestsRequired && !hasDatabase) {
  throw new Error(
    'DB_TESTS_REQUIRED is set but DATABASE_URL is missing: migration tests must not be skipped',
  );
}

describe.skipIf(!hasDatabase)('tenancy migrations', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    await pool.query(`CREATE SCHEMA "${schema}"`);
    const result = await runMigrations(pool, { directory: migrationsDirectory, schema });
    expect(result.applied).toEqual([
      '0001',
      '0002',
      '0003',
      '0004',
      '0005',
      '0006',
      '0007',
      '0008',
      '0009',
      '0010',
      '0011',
      '0012',
      '0013',
      '0014',
      '0015',
      '0016',
      '0017',
      '0018',
      '0019',
      '0020',
      '0021',
      '0022',
      '0023',
      '0024',
      '0028',
      '0034',
      '0035',
      '0036',
      '0037',
      '0039',
      '0040',
      '0041',
      '0042',
      '0044',
      '0045',
      '0046',
      '0047',
      '0048',
      '0049',
      '0050',
      '0051',
      '0052',
      '0053',
      '0054',
      '0055',
      '0056',
      '0057',
      '0058',
      '0059',
      '0060',
      '0061',
      '0062',
      '0063',
      '0064',
      '0065',
      '0066',
      '0067',
      '0068',
      '0069',
      '0070',
      '0071',
      '0072',
      '0073',
      '0074',
    ]);
  });

  afterAll(async () => {
    if (pool !== undefined) {
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await pool.end();
    }
  });

  async function tenant(slug: string): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".tenants (slug, name) VALUES ($1, $2) RETURNING id`,
      [slug, slug],
    );
    return result.rows[0]?.id ?? '';
  }

  async function organization(tenantId: string, githubId: number, login: string): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".organizations (tenant_id, github_org_id, login)
       VALUES ($1, $2, $3) RETURNING id`,
      [tenantId, githubId, login],
    );
    return result.rows[0]?.id ?? '';
  }

  async function member(
    tenantId: string,
    organizationId: string,
    githubUserId: number,
    login: string,
  ): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".members
         (tenant_id, organization_id, github_user_id, login)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [tenantId, organizationId, githubUserId, login],
    );
    return result.rows[0]?.id ?? '';
  }

  async function installation(
    tenantId: string,
    organizationId: string,
    githubId: number,
  ): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".installations
         (tenant_id, organization_id, github_installation_id, app_slug)
       VALUES ($1, $2, $3, 'completetech-review') RETURNING id`,
      [tenantId, organizationId, githubId],
    );
    return result.rows[0]?.id ?? '';
  }

  async function repository(
    tenantId: string,
    organizationId: string,
    installationId: string,
    githubId: number,
    fullName: string,
  ): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".repositories
         (tenant_id, organization_id, installation_id, github_repo_id, full_name)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenantId, organizationId, installationId, githubId, fullName],
    );
    return result.rows[0]?.id ?? '';
  }

  async function pullRequest(
    tenantId: string,
    repositoryId: string,
    number: number,
  ): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".pull_requests
         (tenant_id, repository_id, github_pr_number, title, author_login, base_ref, head_ref, state)
       VALUES ($1, $2, $3, 'A change', 'author', 'main', 'feature', 'open') RETURNING id`,
      [tenantId, repositoryId, number],
    );
    return result.rows[0]?.id ?? '';
  }

  async function commitSnapshot(
    tenantId: string,
    repositoryId: string,
    pullRequestId: string,
    headSha: string,
  ): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".commit_snapshots
         (tenant_id, repository_id, pull_request_id, head_sha, base_sha, files)
       VALUES ($1, $2, $3, $4, $5, '[]'::jsonb) RETURNING id`,
      [tenantId, repositoryId, pullRequestId, headSha, 'c'.repeat(40)],
    );
    return result.rows[0]?.id ?? '';
  }

  async function plan(code: string, tier = 'paid'): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".plans (code, name, tier)
       VALUES ($1, $2, $3) RETURNING id`,
      [code, code, tier],
    );
    return result.rows[0]?.id ?? '';
  }

  async function billingAccount(tenantId: string, channel = 'disabled'): Promise<string> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const account = await client.query<{ id: string }>(
        `INSERT INTO "${schema}".billing_accounts (tenant_id) VALUES ($1) RETURNING id`,
        [tenantId],
      );
      const accountId = account.rows[0]?.id ?? '';
      await client.query(
        `INSERT INTO "${schema}".billing_channels
           (tenant_id, billing_account_id, channel, authoritative, external_ref)
         VALUES ($1, $2, $3, true, $4)`,
        [tenantId, accountId, channel, `test:authoritative:${tenantId}`],
      );
      await client.query('COMMIT');
      return accountId;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function subscription(
    tenantId: string,
    billingAccountId: string,
    planId: string,
  ): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".subscriptions
         (tenant_id, billing_account_id, plan_id, status, current_period_start)
       VALUES ($1, $2, $3, 'active', now()) RETURNING id`,
      [tenantId, billingAccountId, planId],
    );
    return result.rows[0]?.id ?? '';
  }

  async function agentManifest(key: string, version = '1.0.0'): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".agent_manifests
         (key, version, name, document, checksum, created_by)
       VALUES ($1, $2, $1, $3::jsonb, $4, 'owner')
       RETURNING id`,
      [key, version, JSON.stringify({ key, version }), 'a'.repeat(64)],
    );
    return result.rows[0]?.id ?? '';
  }

  async function reviewRun(
    tenantId: string,
    repositoryId: string,
    pullRequestId: string,
    commitSnapshotId: string,
    headSha: string,
  ): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".review_runs
         (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenantId, repositoryId, pullRequestId, commitSnapshotId, headSha],
    );
    return result.rows[0]?.id ?? '';
  }

  async function agentConfiguration(
    tenantId: string,
    repositoryId: string,
    agentManifestId: string,
    version: number,
    modelAlias: string,
  ): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".agent_configurations
         (tenant_id, repository_id, agent_manifest_id, version, model_alias)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenantId, repositoryId, agentManifestId, version, modelAlias],
    );
    return result.rows[0]?.id ?? '';
  }

  async function reviewRunAgent(
    tenantId: string,
    reviewRunId: string,
    agentManifestId: string,
    configurationId: string,
    stage: string,
  ): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".review_run_agents
         (tenant_id, review_run_id, agent_manifest_id, configuration_id, stage, status)
       VALUES ($1, $2, $3, $4, $5, 'completed') RETURNING id`,
      [tenantId, reviewRunId, agentManifestId, configurationId, stage],
    );
    return result.rows[0]?.id ?? '';
  }

  it('creates every tenant-scoped table with a tenant_id column', async () => {
    const tables = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = $1 AND table_type = 'BASE TABLE'`,
      [schema],
    );
    const names = tables.rows.map((row) => row.table_name);
    expect(names).toEqual(
      expect.arrayContaining([
        'tenants',
        'organizations',
        'repositories',
        'repository_installation_bindings',
        'installations',
        'members',
        'roles',
        'member_roles',
        'webhook_deliveries',
        'webhook_outbox',
        'delivery_reconciliations',
        'pull_requests',
        'commit_snapshots',
        'review_runs',
        'policy_versions',
        'repository_config_snapshots',
        'plans',
        'billing_accounts',
        'billing_channels',
        'subscriptions',
        'entitlements',
        'agent_manifests',
        'agent_manifest_retention',
        'agent_configurations',
        'fusion_groups',
        'fusion_group_members',
        'review_run_agents',
        'payment_provider_events',
        'reconciliation_records',
        'audit_events',
        'security_audit_events',
        'usage_ledger_accounts',
        'usage_reservations',
        'usage_events',
        'usage_settlements',
        'model_invocations',
        'findings',
        'finding_evidence',
        'finding_votes',
        'resolution_events',
        'consensus_decisions',
        'github_publications',
        'review_checks',
        'feedback_signals',
        'suppressions',
        'overrides',
        'workflow_templates',
        'workflow_versions',
        'workflow_stages',
      ]),
    );

    for (const table of names.filter(
      (name) =>
        ![
          'tenants',
          'schema_migrations',
          'plans',
          'agent_manifests',
          // Catalog-wide retention markers reveal no tenant or run identities.
          'agent_manifest_retention',
          'security_audit_events',
          'webhook_installation_routes',
          'webhook_dispatch_routes',
          'webhook_consumer_routes',
          // Administrator-owned role/capability routing metadata has no payload
          // access and is denied to ordinary tenant credentials.
          'installation_control_grants',
        ].includes(name),
    )) {
      const columns = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2`,
        [schema, table],
      );
      expect(
        columns.rows.map((row) => row.column_name),
        `${table} must be tenant scoped`,
      ).toContain('tenant_id');
    }
  });

  it('drops the tenancy indexes already covered by unique constraints', async () => {
    const indexes = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = $1
          AND indexname = ANY($2::text[])
        ORDER BY indexname`,
      [
        schema,
        ['organizations_tenant_id_idx', 'roles_tenant_id_idx', 'repositories_tenant_full_name_idx'],
      ],
    );
    expect(indexes.rows).toEqual([]);
  });

  it('seeds the canonical role model and audits role grants and revocations', async () => {
    const tenantId = await tenant('role-model-tenant');
    const seeded = await pool.query<{ id: string; key: string; name: string }>(
      `SELECT id, key, name FROM "${schema}".roles WHERE tenant_id = $1 ORDER BY key`,
      [tenantId],
    );
    expect(seeded.rows.map((row) => row.key)).toEqual([...ROLE_KEYS].sort());
    const seededNames = new Map(seeded.rows.map((row) => [row.key, row.name]));
    for (const role of ROLE_CATALOG) {
      expect(seededNames.get(role.key), `${role.key} name must match the catalog`).toBe(role.name);
    }

    const organizationId = await organization(tenantId, 9401, 'role-model-org');
    const memberId = await member(tenantId, organizationId, 9401, 'role-model-user');
    const planRoleId = seeded.rows.find((row) => row.key === 'plan_approver')?.id ?? '';
    const billingRoleId = seeded.rows.find((row) => row.key === 'billing_admin')?.id ?? '';
    expect(planRoleId).not.toBe('');
    expect(billingRoleId).not.toBe('');

    await pool.query(
      `INSERT INTO "${schema}".member_roles (tenant_id, member_id, role_id)
       VALUES ($1, $2, $3)`,
      [tenantId, memberId, planRoleId],
    );

    const granted = await pool.query<{ action: string; details: Record<string, unknown> }>(
      `SELECT action, details FROM "${schema}".audit_events
       WHERE tenant_id = $1 ORDER BY occurred_at`,
      [tenantId],
    );
    expect(granted.rows).toHaveLength(1);
    expect(granted.rows[0]?.action).toBe('member.role.granted');
    expect(granted.rows[0]?.details).toMatchObject({
      role_id: planRoleId,
      role_key: 'plan_approver',
    });

    await expect(
      pool.query(
        `UPDATE "${schema}".member_roles SET role_id = $1
         WHERE tenant_id = $2 AND member_id = $3 AND role_id = $4`,
        [billingRoleId, tenantId, memberId, planRoleId],
      ),
    ).rejects.toThrow('immutable');
    await expect(pool.query(`TRUNCATE TABLE "${schema}".member_roles`)).rejects.toThrow('retained');
    await expect(
      pool.query(`UPDATE "${schema}".roles SET key = 'super_admin' WHERE id = $1`, [planRoleId]),
    ).rejects.toThrow('immutable');

    await pool.query(
      `DELETE FROM "${schema}".member_roles
       WHERE tenant_id = $1 AND member_id = $2 AND role_id = $3`,
      [tenantId, memberId, planRoleId],
    );
    const audited = await pool.query<{ action: string }>(
      `SELECT action FROM "${schema}".audit_events
       WHERE tenant_id = $1 ORDER BY occurred_at`,
      [tenantId],
    );
    expect(audited.rows.map((row) => row.action)).toEqual([
      'member.role.granted',
      'member.role.revoked',
    ]);

    await pool.query(
      `INSERT INTO "${schema}".member_roles (tenant_id, member_id, role_id)
       VALUES ($1, $2, $3)`,
      [tenantId, memberId, billingRoleId],
    );
    await pool.query(`DELETE FROM "${schema}".roles WHERE id = $1 AND tenant_id = $2`, [
      billingRoleId,
      tenantId,
    ]);
    const deletedRoleRevoke = await pool.query<{ details: Record<string, unknown> }>(
      `SELECT details FROM "${schema}".audit_events
       WHERE tenant_id = $1 AND action = 'member.role.revoked'
         AND details->>'role_key' = 'billing_admin'
       ORDER BY occurred_at DESC LIMIT 1`,
      [tenantId],
    );
    expect(deletedRoleRevoke.rows[0]?.details).toMatchObject({ role_key: 'billing_admin' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".roles (tenant_id, key, name)
         VALUES ($1, 'super_admin', 'Super admin')`,
        [tenantId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    const otherTenantId = await tenant('role-model-other-tenant');
    const otherOrganizationId = await organization(otherTenantId, 9402, 'role-model-other-org');
    const otherMemberId = await member(
      otherTenantId,
      otherOrganizationId,
      9402,
      'role-model-other-user',
    );
    await expect(
      pool.query(
        `INSERT INTO "${schema}".member_roles (tenant_id, member_id, role_id)
         VALUES ($1, $2, $3)`,
        [otherTenantId, otherMemberId, planRoleId],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    await expect(
      pool.query(`DELETE FROM "${schema}".tenants WHERE id = $1`, [tenantId]),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('restricts the 0017 index drops to the target schema', async () => {
    const targetSchema = `test_${Math.random().toString(36).slice(2, 10)}`;
    const backupSchema = `test_${Math.random().toString(36).slice(2, 10)}`;
    try {
      await pool.query(`CREATE SCHEMA "${targetSchema}"`);
      await pool.query(`CREATE SCHEMA "${backupSchema}"`);
      await pool.query(`CREATE TABLE "${backupSchema}".index_probe (tenant_id uuid)`);
      await pool.query(
        `CREATE INDEX organizations_tenant_id_idx ON "${backupSchema}".index_probe (tenant_id)`,
      );

      const source = readFileSync(
        join(migrationsDirectory, '0017_drop_redundant_tenancy_indexes.sql'),
        'utf8',
      );
      const client = await pool.connect();
      try {
        await client.query(`SET search_path TO "${targetSchema}", "${backupSchema}"`);
        await client.query(source);
      } finally {
        await client.query('RESET search_path').catch(() => {
          // The pooled session may already be gone; dropping it is also safe.
        });
        client.release();
      }

      const backupIndex = await pool.query(
        `SELECT 1
           FROM pg_class AS relation
           JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
          WHERE namespace.nspname = $1
            AND relation.relname = 'organizations_tenant_id_idx'`,
        [backupSchema],
      );
      expect(backupIndex.rowCount).toBe(1);
    } finally {
      await pool.query(`DROP SCHEMA IF EXISTS "${targetSchema}" CASCADE`);
      await pool.query(`DROP SCHEMA IF EXISTS "${backupSchema}" CASCADE`);
    }
  });

  it('stores immutable workflow versions and node-typed stages', async () => {
    const tenantId = await tenant('workflow-tenant');
    const otherTenantId = await tenant('workflow-other-tenant');

    const template = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".workflow_templates (tenant_id, slug, name, description)
       VALUES ($1, 'balanced-v1', 'Balanced', 'A balanced workflow') RETURNING id`,
      [tenantId],
    );
    const templateId = template.rows[0]?.id ?? '';

    const version = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".workflow_versions
         (tenant_id, template_id, version, document, content_hash)
       VALUES ($1, $2, 1, '{"nodes":[]}'::jsonb, repeat('a', 64))
       RETURNING id`,
      [tenantId, templateId],
    );
    const versionId = version.rows[0]?.id ?? '';

    const nodeTypes = [
      'trigger',
      'routing',
      'shared_scanner',
      'specialist_agent',
      'model_turn',
      'context_transform',
      'parallel_branch',
      'consensus',
      'arbitrator',
      'budget',
      'human',
      'publisher',
      're_review',
      'finish',
    ] as const;
    for (const [index, nodeType] of nodeTypes.entries()) {
      await pool.query(
        `INSERT INTO "${schema}".workflow_stages
           (tenant_id, workflow_version_id, stage_key, node_type, ordinal, config)
         VALUES ($1, $2, $3, $4, $5, '{}'::jsonb)`,
        [tenantId, versionId, `${nodeType}-${index + 1}`, nodeType, index + 1],
      );
    }
    const stageCount = await pool.query<{ count: string }>(
      `SELECT count(*) FROM "${schema}".workflow_stages
        WHERE tenant_id = $1 AND workflow_version_id = $2`,
      [tenantId, versionId],
    );
    expect(stageCount.rows[0]?.count).toBe(String(nodeTypes.length));

    await expect(
      pool.query(`UPDATE "${schema}".workflow_versions SET document = '{}' WHERE id = $1`, [
        versionId,
      ]),
    ).rejects.toThrow('immutable');
    await expect(
      pool.query(`DELETE FROM "${schema}".workflow_versions WHERE id = $1`, [versionId]),
    ).rejects.toThrow('immutable');
    await expect(
      pool.query(`UPDATE "${schema}".workflow_stages SET node_type = 'finish'`),
    ).rejects.toThrow('immutable');
    await expect(pool.query(`TRUNCATE TABLE "${schema}".workflow_stages`)).rejects.toThrow(
      'immutable',
    );

    await expect(
      pool.query(
        `INSERT INTO "${schema}".workflow_versions
           (tenant_id, template_id, version, document, content_hash)
         VALUES ($1, $2, 2, '{}'::jsonb, 'not-a-hash')`,
        [tenantId, templateId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      pool.query(
        `INSERT INTO "${schema}".workflow_versions
           (tenant_id, template_id, version, document, content_hash)
         VALUES ($1, $2, 1, '{}'::jsonb, repeat('b', 64))`,
        [tenantId, templateId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      pool.query(
        `INSERT INTO "${schema}".workflow_versions
           (tenant_id, template_id, version, document, content_hash)
         VALUES ($1, $2, 2, '{}'::jsonb, repeat('b', 64))`,
        [otherTenantId, templateId],
      ),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      pool.query(
        `INSERT INTO "${schema}".workflow_stages
           (tenant_id, workflow_version_id, stage_key, node_type, ordinal, config)
         VALUES ($1, $2, 'unknown', 'not_a_node', 99, '{}'::jsonb)`,
        [tenantId, versionId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('enforces unique constraints inside a tenant', async () => {
    const tenantId = await tenant('acme');
    await organization(tenantId, 1001, 'acme');

    await expect(organization(tenantId, 1001, 'acme-other')).rejects.toMatchObject({
      code: '23505',
    });
    await expect(organization(tenantId, 1002, 'acme')).rejects.toMatchObject({ code: '23505' });
  });

  it('rejects a repository that references another tenant organization', async () => {
    const tenantA = await tenant('tenant-a');
    const tenantB = await tenant('tenant-b');
    const orgA = await organization(tenantA, 2001, 'tenant-a');
    const installationA = await installation(tenantA, orgA, 3001);

    await expect(
      pool.query(
        `INSERT INTO "${schema}".repositories
           (tenant_id, organization_id, installation_id, github_repo_id, full_name)
         VALUES ($1, $2, $3, 4001, 'tenant-a/repo')`,
        [tenantB, orgA, installationA],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('rejects a repository that uses an installation from another organization', async () => {
    const tenantId = await tenant('same-tenant');
    const orgA = await organization(tenantId, 5001, 'same-org-a');
    const orgB = await organization(tenantId, 5002, 'same-org-b');
    const installationA = await installation(tenantId, orgA, 6001);

    await expect(
      pool.query(
        `INSERT INTO "${schema}".repositories
           (tenant_id, organization_id, installation_id, github_repo_id, full_name)
         VALUES ($1, $2, $3, 6002, 'same-org-b/repo')`,
        [tenantId, orgB, installationA],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('keeps global webhook routing projections limited to trusted identity metadata', async () => {
    for (const [table, expected] of [
      [
        'webhook_installation_routes',
        [
          'app_namespace',
          'github_app_id',
          'github_installation_id',
          'installation_id',
          'routing_tenant',
        ],
      ],
      ['webhook_dispatch_routes', ['due_at', 'reference_id', 'routing_tenant']],
      ['webhook_consumer_routes', ['app_namespace', 'reference_id', 'routing_tenant']],
    ] as const) {
      const columns = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2 ORDER BY column_name`,
        [schema, table],
      );
      expect(columns.rows.map((row) => row.column_name)).toEqual([...expected].sort());
    }
  });

  it('rejects a webhook delivery with the same delivery ID twice', async () => {
    const tenantId = await tenant('delivery-tenant');
    const insert = () =>
      pool.query(
        `INSERT INTO "${schema}".webhook_deliveries
           (tenant_id, app_slug, delivery_id, event, payload, signature_valid)
         VALUES ($1, 'completetech-review', 'delivery-1', 'pull_request', '{}'::jsonb, true)`,
        [tenantId],
      );

    await insert();
    await expect(insert()).rejects.toMatchObject({ code: '23505' });

    await pool.query(
      `INSERT INTO "${schema}".delivery_reconciliations
         (tenant_id, app_slug, delivery_id, status)
       VALUES ($1, 'completetech-review', 'delivery-1', 'reconciled')`,
      [tenantId],
    );
    await expect(
      pool.query(
        `INSERT INTO "${schema}".delivery_reconciliations
           (tenant_id, app_slug, delivery_id, status)
         VALUES ($1, 'completetech-review', 'delivery-missing', 'missing')`,
        [tenantId],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('keeps same-tenant delivery and reconciliation identities distinct across apps', async () => {
    const tenantId = await tenant('app-delivery-tenant');
    for (const app of ['review', 'planner']) {
      await pool.query(
        `INSERT INTO "${schema}".webhook_deliveries
           (tenant_id, app_slug, delivery_id, event, payload, signature_valid)
         VALUES ($1, $2, 'shared-delivery-id', 'pull_request', '{}'::jsonb, true)`,
        [tenantId, app],
      );
      await pool.query(
        `INSERT INTO "${schema}".delivery_reconciliations
           (tenant_id, app_slug, delivery_id, status)
         VALUES ($1, $2, 'shared-delivery-id', 'reconciled')`,
        [tenantId, app],
      );
    }
    const keys = await pool.query<{ app_slug: string; idempotency_key: string }>(
      `SELECT app_slug, idempotency_key FROM "${schema}".delivery_reconciliations
       WHERE tenant_id = $1 ORDER BY app_slug`,
      [tenantId],
    );
    expect(keys.rows).toHaveLength(2);
    expect(new Set(keys.rows.map((row) => row.idempotency_key)).size).toBe(2);
    await expect(
      pool.query(
        `INSERT INTO "${schema}".delivery_reconciliations
           (tenant_id, app_slug, delivery_id, status)
         VALUES ($1, 'review', 'shared-delivery-id', 'reconciled')`,
        [tenantId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('refuses an ingress downgrade with operator configuration and restores forced RLS', async () => {
    const tenantId = await tenant('ingress-rollback-tenant');
    const organizationId = await organization(tenantId, 6901, 'ingress-rollback-org');
    const installationId = await installation(tenantId, organizationId, 6902);
    await pool.query(
      `UPDATE "${schema}".installations SET app_namespace = 'review', github_app_id = 6903
       WHERE id = $1`,
      [installationId],
    );
    const forced = () =>
      pool.query<{ relname: string; relforcerowsecurity: boolean }>(
        `SELECT c.relname, c.relforcerowsecurity FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relkind = 'r' ORDER BY c.relname`,
        [schema],
      );
    const before = (await forced()).rows;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
      await expect(
        client.query(
          readFileSync(join(migrationsDirectory, '0023_durable_webhook_ingress.down.sql'), 'utf8'),
        ),
      ).rejects.toMatchObject({
        code: 'P0001',
        message: 'durable ingress requires reviewed drain/export before downgrade',
      });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect((await forced()).rows).toEqual(before);
    const retained = await pool.query<{ github_app_id: string }>(
      `SELECT github_app_id FROM "${schema}".installations WHERE id = $1`,
      [installationId],
    );
    expect(retained.rows).toEqual([{ github_app_id: '6903' }]);
  });

  it('binds a review run to its commit snapshot and exact head SHA', async () => {
    const tenantId = await tenant('review-tenant');
    const orgId = await organization(tenantId, 7001, 'review-tenant');
    const installationId = await installation(tenantId, orgId, 7002);
    const repositoryId = await repository(
      tenantId,
      orgId,
      installationId,
      7003,
      'review-tenant/repo',
    );
    const pullRequestId = await pullRequest(tenantId, repositoryId, 7);
    const headSha = 'a'.repeat(40);
    const snapshotId = await commitSnapshot(tenantId, repositoryId, pullRequestId, headSha);

    await expect(
      pool.query(
        `INSERT INTO "${schema}".review_runs
           (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenantId, repositoryId, pullRequestId, snapshotId, 'b'.repeat(40)],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    const inserted = await pool.query<{ id: string; head_sha: string }>(
      `INSERT INTO "${schema}".review_runs
         (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, head_sha`,
      [tenantId, repositoryId, pullRequestId, snapshotId, headSha],
    );
    expect(inserted.rows[0]?.head_sha).toBe(headSha);

    const otherPr = await pullRequest(tenantId, repositoryId, 8);
    await expect(
      pool.query(
        `INSERT INTO "${schema}".review_runs
           (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenantId, repositoryId, otherPr, snapshotId, headSha],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    // Two pull requests may legitimately share a head commit; each gets its own
    // snapshot because the snapshot is bound to the pull request that produced it.
    const otherSnapshot = await commitSnapshot(tenantId, repositoryId, otherPr, headSha);
    const otherRun = await pool.query<{ head_sha: string }>(
      `INSERT INTO "${schema}".review_runs
         (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha)
       VALUES ($1, $2, $3, $4, $5) RETURNING head_sha`,
      [tenantId, repositoryId, otherPr, otherSnapshot, headSha],
    );
    expect(otherRun.rows[0]?.head_sha).toBe(headSha);
  });

  it('keeps pull-request numbers unique within a repository', async () => {
    const tenantId = await tenant('pr-tenant');
    const orgId = await organization(tenantId, 8001, 'pr-tenant');
    const installationId = await installation(tenantId, orgId, 8002);
    const repositoryId = await repository(tenantId, orgId, installationId, 8003, 'pr-tenant/repo');

    await pullRequest(tenantId, repositoryId, 9);
    await expect(pullRequest(tenantId, repositoryId, 9)).rejects.toMatchObject({ code: '23505' });
  });

  it('makes a policy version immutable once a review run references it', async () => {
    const tenantId = await tenant('policy-tenant');
    const orgId = await organization(tenantId, 9001, 'policy-tenant');
    const installationId = await installation(tenantId, orgId, 9002);
    const repositoryId = await repository(
      tenantId,
      orgId,
      installationId,
      9003,
      'policy-tenant/repo',
    );
    const pullRequestId = await pullRequest(tenantId, repositoryId, 10);
    const headSha = 'e'.repeat(40);
    const snapshotId = await commitSnapshot(tenantId, repositoryId, pullRequestId, headSha);

    const policy = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".policy_versions
         (tenant_id, scope, repository_id, version, document, checksum, created_by)
       VALUES ($1, 'repository', $2, 1, '{"blocking":"high"}'::jsonb, $3, 'owner')
       RETURNING id`,
      [tenantId, repositoryId, 'f'.repeat(64)],
    );
    const policyId = policy.rows[0]?.id ?? '';

    await pool.query(
      `INSERT INTO "${schema}".review_runs
         (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha, policy_version_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenantId, repositoryId, pullRequestId, snapshotId, headSha, policyId],
    );

    await expect(
      pool.query(
        `UPDATE "${schema}".policy_versions SET document = '{"blocking":"low"}'::jsonb
         WHERE id = $1`,
        [policyId],
      ),
    ).rejects.toThrow('immutable');

    await expect(
      pool.query(`DELETE FROM "${schema}".policy_versions WHERE id = $1`, [policyId]),
    ).rejects.toThrow('immutable');

    const otherRepositoryId = await repository(
      tenantId,
      orgId,
      installationId,
      9004,
      'policy-tenant/other',
    );
    const otherPolicy = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".policy_versions
         (tenant_id, scope, repository_id, version, document, checksum, created_by)
       VALUES ($1, 'repository', $2, 1, '{}'::jsonb, $3, 'owner') RETURNING id`,
      [tenantId, otherRepositoryId, 'c'.repeat(64)],
    );
    await expect(
      pool.query(
        `INSERT INTO "${schema}".review_runs
           (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha, policy_version_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [tenantId, repositoryId, pullRequestId, snapshotId, headSha, otherPolicy.rows[0]?.id],
      ),
    ).rejects.toThrow('scoped to repository');

    const unreferenced = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".policy_versions
         (tenant_id, scope, repository_id, version, document, checksum, created_by)
       VALUES ($1, 'repository', $2, 2, '{}'::jsonb, $3, 'owner') RETURNING id`,
      [tenantId, repositoryId, 'a'.repeat(64)],
    );
    await pool.query(
      `UPDATE "${schema}".policy_versions SET document = '{"blocking":"low"}'::jsonb
       WHERE id = $1`,
      [unreferenced.rows[0]?.id],
    );

    await expect(
      pool.query(
        `INSERT INTO "${schema}".policy_versions
           (tenant_id, scope, repository_id, version, document, checksum, created_by)
         VALUES ($1, 'repository', $2, 1, '{}'::jsonb, $3, 'owner')`,
        [tenantId, repositoryId, 'b'.repeat(64)],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('records the source branch and SHA of a configuration snapshot', async () => {
    const tenantId = await tenant('config-tenant');
    const orgId = await organization(tenantId, 9101, 'config-tenant');
    const installationId = await installation(tenantId, orgId, 9102);
    const repositoryId = await repository(
      tenantId,
      orgId,
      installationId,
      9103,
      'config-tenant/repo',
    );
    const sourceSha = 'd'.repeat(40);

    const inserted = await pool.query<{ source_branch: string; source_sha: string }>(
      `INSERT INTO "${schema}".repository_config_snapshots
         (tenant_id, repository_id, source_branch, source_sha, document)
       VALUES ($1, $2, 'main', $3, '{"agents":[]}'::jsonb)
       RETURNING source_branch, source_sha`,
      [tenantId, repositoryId, sourceSha],
    );
    expect(inserted.rows[0]).toEqual({ source_branch: 'main', source_sha: sourceSha });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".repository_config_snapshots
           (tenant_id, repository_id, source_branch, source_sha, document)
         VALUES ($1, $2, 'main', $3, '{}'::jsonb)`,
        [tenantId, repositoryId, sourceSha],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('requires exactly one authoritative billing channel per tenant', async () => {
    const tenantId = await tenant('billing-channel-tenant');

    await expect(
      pool.query(`INSERT INTO "${schema}".billing_accounts (tenant_id) VALUES ($1)`, [tenantId]),
    ).rejects.toThrow('exactly one authoritative billing channel');

    const accountId = await billingAccount(tenantId);

    await expect(
      pool.query(
        `INSERT INTO "${schema}".billing_channels
           (tenant_id, billing_account_id, channel, authoritative, external_ref)
         VALUES ($1, $2, 'stripe', true, 'test:duplicate')`,
        [tenantId, accountId],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE "${schema}".billing_channels SET effective_to = now()
         WHERE tenant_id = $1 AND authoritative AND effective_to IS NULL`,
        [tenantId],
      );
      await client.query(
        `INSERT INTO "${schema}".billing_channels
           (tenant_id, billing_account_id, channel, authoritative, external_ref)
         VALUES ($1, $2, 'stripe', true, 'test:replacement')`,
        [tenantId, accountId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const open = await pool.query<{ channel: string }>(
      `SELECT channel FROM "${schema}".billing_channels
       WHERE tenant_id = $1 AND authoritative AND effective_to IS NULL`,
      [tenantId],
    );
    expect(open.rows).toEqual([{ channel: 'stripe' }]);

    await expect(
      pool.query(
        `DELETE FROM "${schema}".billing_channels
         WHERE tenant_id = $1 AND authoritative AND effective_to IS NULL`,
        [tenantId],
      ),
    ).rejects.toThrow('exactly one authoritative billing channel');
  });

  it('derives non-null, retry-stable keys for omitted idempotency keys', async () => {
    const tenantId = await tenant('idempotency-key-tenant');
    const organizationId = await organization(tenantId, 9101, 'idempotency-key-org');
    const installationId = await installation(tenantId, organizationId, 9101);
    const repositoryId = await repository(
      tenantId,
      organizationId,
      installationId,
      9101,
      'idempotency-key/repo',
    );
    const pullRequestId = await pullRequest(tenantId, repositoryId, 1);
    const headSha = 'e'.repeat(40);
    const snapshotId = await commitSnapshot(tenantId, repositoryId, pullRequestId, headSha);
    const runId = await reviewRun(tenantId, repositoryId, pullRequestId, snapshotId, headSha);
    const manifestId = await agentManifest('idempotency-key-agent');

    // configuration_id is nullable, so the trigger must coalesce it instead of
    // producing a NULL key.
    const keylessAgent = await pool.query<{ idempotency_key: string }>(
      `INSERT INTO "${schema}".review_run_agents
         (tenant_id, review_run_id, agent_manifest_id, stage, status)
       VALUES ($1, $2, $3, 'review', 'pending')
       RETURNING idempotency_key`,
      [tenantId, runId, manifestId],
    );
    expect(keylessAgent.rows[0]?.idempotency_key).toMatch(/^db:agent:/);
    await expect(
      pool.query(
        `INSERT INTO "${schema}".review_run_agents
           (tenant_id, review_run_id, agent_manifest_id, stage, status)
         VALUES ($1, $2, $3, 'review', 'pending')`,
        [tenantId, runId, manifestId],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    const planId = await plan('idempotency-key-plan');
    const accountId = await billingAccount(tenantId, 'stripe');

    const client = await pool.connect();
    try {
      await client.query(`SET TIME ZONE 'UTC'`);
      const keylessChannel = await client.query<{ idempotency_key: string }>(
        `INSERT INTO "${schema}".billing_channels
           (tenant_id, billing_account_id, channel, authoritative, external_ref, effective_from)
         VALUES ($1, $2, 'marketplace', false, 'provider-event-1', '2027-01-01T00:00:00Z')
         RETURNING idempotency_key`,
        [tenantId, accountId],
      );
      expect(keylessChannel.rows[0]?.idempotency_key).toContain('provider-event-1');

      await client.query(`SET TIME ZONE 'America/New_York'`);
      await expect(
        client.query(
          `INSERT INTO "${schema}".billing_channels
             (tenant_id, billing_account_id, channel, authoritative, external_ref, effective_from)
           VALUES ($1, $2, 'marketplace', false, 'provider-event-1', '2027-01-01T00:00:00Z')`,
          [tenantId, accountId],
        ),
      ).rejects.toMatchObject({ code: '23505' });

      const keylessSubscription = await client.query<{ idempotency_key: string }>(
        `INSERT INTO "${schema}".subscriptions
           (tenant_id, billing_account_id, plan_id, status, current_period_start)
         VALUES ($1, $2, $3, 'active', '2028-01-01T00:00:00Z')
         RETURNING idempotency_key`,
        [tenantId, accountId, planId],
      );
      expect(keylessSubscription.rows[0]?.idempotency_key).toMatch(/^db:subscription:/);

      await client.query(`SET TIME ZONE 'Asia/Tokyo'`);
      await expect(
        client.query(
          `INSERT INTO "${schema}".subscriptions
             (tenant_id, billing_account_id, plan_id, status, current_period_start)
           VALUES ($1, $2, $3, 'active', '2028-01-01T00:00:00Z')`,
          [tenantId, accountId, planId],
        ),
      ).rejects.toMatchObject({ code: '23505' });
    } finally {
      await client.query(`SET TIME ZONE 'UTC'`);
      client.release();
    }

    // A keyless billing-channel change without a provider reference has no stable
    // identity, so it must fail closed instead of deriving a now()-based key.
    await expect(
      pool.query(
        `INSERT INTO "${schema}".billing_channels
           (tenant_id, billing_account_id, channel, authoritative)
         VALUES ($1, $2, 'invoice', false)`,
        [tenantId, accountId],
      ),
    ).rejects.toThrow('require idempotency_key or external_ref');
  });

  it('keeps entitlements effective-dated and non-overlapping', async () => {
    const tenantId = await tenant('billing-entitlement-tenant');
    const planId = await plan('team');
    const accountId = await billingAccount(tenantId);
    const subscriptionId = await subscription(tenantId, accountId, planId);

    const insertEntitlement = (from: string, to: string) =>
      pool.query(
        `INSERT INTO "${schema}".entitlements
           (tenant_id, billing_account_id, subscription_id, key, value, source, effective_from, effective_to)
         VALUES ($1, $2, $3, 'review_units_monthly', '{"limit":100}'::jsonb, 'subscription', $4, $5)`,
        [tenantId, accountId, subscriptionId, from, to],
      );

    await insertEntitlement('2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z');
    await expect(
      insertEntitlement('2026-01-15T00:00:00Z', '2026-03-01T00:00:00Z'),
    ).rejects.toMatchObject({ code: '23P01' });
    await insertEntitlement('2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z');
    await expect(
      insertEntitlement('2026-04-01T00:00:00Z', '2026-03-01T00:00:00Z'),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('allows one billing account per tenant and one plan per code', async () => {
    const tenantId = await tenant('billing-account-tenant');
    await billingAccount(tenantId);

    await expect(
      pool.query(`INSERT INTO "${schema}".billing_accounts (tenant_id) VALUES ($1)`, [tenantId]),
    ).rejects.toMatchObject({ code: '23505' });

    await plan('unique-plan');
    await expect(plan('unique-plan')).rejects.toMatchObject({ code: '23505' });
  });

  it('freezes an agent manifest once a run uses it', async () => {
    const tenantId = await tenant('agent-tenant');
    const orgId = await organization(tenantId, 10001, 'agent-tenant');
    const installationId = await installation(tenantId, orgId, 10002);
    const repositoryId = await repository(
      tenantId,
      orgId,
      installationId,
      10003,
      'agent-tenant/repo',
    );
    const pullRequestId = await pullRequest(tenantId, repositoryId, 11);
    const headSha = 'f'.repeat(40);
    const snapshotId = await commitSnapshot(tenantId, repositoryId, pullRequestId, headSha);
    const runId = await reviewRun(tenantId, repositoryId, pullRequestId, snapshotId, headSha);

    const manifestId = await agentManifest('threat-sentinel');
    const configuration = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".agent_configurations
         (tenant_id, repository_id, agent_manifest_id, version, model_alias)
       VALUES ($1, $2, $3, 1, 'deep') RETURNING id`,
      [tenantId, repositoryId, manifestId],
    );
    const configurationId = configuration.rows[0]?.id ?? '';

    await expect(
      pool.query(
        `INSERT INTO "${schema}".agent_configurations
           (tenant_id, repository_id, agent_manifest_id, version, model_alias)
         VALUES ($1, $2, $3, 1, 'fast')`,
        [tenantId, repositoryId, manifestId],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    await pool.query(
      `INSERT INTO "${schema}".review_run_agents
         (tenant_id, review_run_id, agent_manifest_id, configuration_id, stage, status)
       VALUES ($1, $2, $3, $4, 'review', 'completed')`,
      [tenantId, runId, manifestId, configurationId],
    );

    await expect(
      pool.query(`UPDATE "${schema}".agent_manifests SET document = '{}'::jsonb WHERE id = $1`, [
        manifestId,
      ]),
    ).rejects.toThrow('immutable');

    await expect(
      pool.query(`DELETE FROM "${schema}".agent_manifests WHERE id = $1`, [manifestId]),
    ).rejects.toThrow('immutable');

    const unusedManifest = await agentManifest('docsmith');
    await pool.query(
      `UPDATE "${schema}".agent_manifests SET document = '{"edited":true}'::jsonb
       WHERE id = $1`,
      [unusedManifest],
    );

    await expect(agentManifest('threat-sentinel')).rejects.toMatchObject({ code: '23505' });
  });

  it('lists fusion group members in order for a run', async () => {
    const tenantId = await tenant('fusion-tenant');
    const orgId = await organization(tenantId, 10101, 'fusion-tenant');
    const installationId = await installation(tenantId, orgId, 10102);
    const repositoryId = await repository(
      tenantId,
      orgId,
      installationId,
      10103,
      'fusion-tenant/repo',
    );
    const pullRequestId = await pullRequest(tenantId, repositoryId, 12);
    const headSha = '1'.repeat(40);
    const snapshotId = await commitSnapshot(tenantId, repositoryId, pullRequestId, headSha);
    const runId = await reviewRun(tenantId, repositoryId, pullRequestId, snapshotId, headSha);

    const first = await agentManifest('access-first');
    const second = await agentManifest('perf-lens');
    const third = await agentManifest('race-watch');
    const group = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".fusion_groups (tenant_id, review_run_id, name)
       VALUES ($1, $2, 'primary') RETURNING id`,
      [tenantId, runId],
    );
    const groupId = group.rows[0]?.id ?? '';

    await pool.query(
      `INSERT INTO "${schema}".fusion_group_members
         (tenant_id, fusion_group_id, agent_manifest_id, position)
       VALUES ($1, $2, $3, 0), ($1, $2, $4, 1)`,
      [tenantId, groupId, first, second],
    );

    const members = await pool.query<{ key: string }>(
      `SELECT manifest.key
       FROM "${schema}".fusion_group_members AS member
       JOIN "${schema}".agent_manifests AS manifest ON manifest.id = member.agent_manifest_id
       WHERE member.tenant_id = $1 AND member.fusion_group_id = $2
       ORDER BY member.position`,
      [tenantId, groupId],
    );
    expect(members.rows.map((row) => row.key)).toEqual(['access-first', 'perf-lens']);

    await expect(
      pool.query(
        `INSERT INTO "${schema}".fusion_group_members
           (tenant_id, fusion_group_id, agent_manifest_id, position)
         VALUES ($1, $2, $3, 2)`,
        [tenantId, groupId, first],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".fusion_group_members
           (tenant_id, fusion_group_id, agent_manifest_id, position)
         VALUES ($1, $2, $3, 1)`,
        [tenantId, groupId, third],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('stores provider events idempotently by provider and event ID', async () => {
    const tenantId = await tenant('payment-tenant');
    const accountId = await billingAccount(tenantId);

    const insertEvent = (provider: string, eventId: string) =>
      pool.query(
        `INSERT INTO "${schema}".payment_provider_events
           (tenant_id, billing_account_id, provider, provider_event_id, event_type, payload)
         VALUES ($1, $2, $3, $4, 'checkout.session.completed', '{}'::jsonb)`,
        [tenantId, accountId, provider, eventId],
      );

    const first = await insertEvent('stripe', 'evt_1');
    expect(first.rowCount).toBe(1);
    await expect(insertEvent('stripe', 'evt_1')).rejects.toMatchObject({ code: '23505' });
    await insertEvent('github_marketplace', 'evt_1');
  });

  it('records reconciliation outcomes idempotently', async () => {
    const tenantId = await tenant('reconciliation-tenant');
    const accountId = await billingAccount(tenantId);

    const insertOutcome = (key: string, outcome: string) =>
      pool.query<{ outcome: string }>(
        `INSERT INTO "${schema}".reconciliation_records
           (tenant_id, billing_account_id, provider, reconciliation_key, object_type, object_id, outcome, details)
         VALUES ($1, $2, 'stripe', $3, 'subscription', 'sub_123', $4, '{"source":"stripe"}'::jsonb)
         RETURNING outcome`,
        [tenantId, accountId, key, outcome],
      );

    const matched = await insertOutcome('sub_123:2026-01', 'matched');
    expect(matched.rows[0]?.outcome).toBe('matched');
    await expect(insertOutcome('sub_123:2026-01', 'matched')).rejects.toMatchObject({
      code: '23505',
    });
    const mismatched = await insertOutcome('sub_123:2026-02', 'mismatched');
    expect(mismatched.rows[0]?.outcome).toBe('mismatched');
  });

  it('stores audit events append-only with actor, action, scope and SHA', async () => {
    const tenantId = await tenant('audit-tenant');
    const headSha = 'a'.repeat(40);

    const inserted = await pool.query<{ id: string; action: string; scope: string }>(
      `INSERT INTO "${schema}".audit_events
         (tenant_id, actor_type, actor_id, actor_login, action, scope, resource_type, resource_id, head_sha, details)
       VALUES ($1, 'github_app', 'review-app', 'ctr-review', 'review.published',
               'repository:audit-tenant/repo', 'pull_request', '12', $2,
               '{"decision":"non_blocking"}'::jsonb)
       RETURNING id, action, scope`,
      [tenantId, headSha],
    );
    expect(inserted.rows[0]).toMatchObject({
      action: 'review.published',
      scope: 'repository:audit-tenant/repo',
    });

    await expect(
      pool.query(`UPDATE "${schema}".audit_events SET action = 'review.edited'`),
    ).rejects.toThrow('append-only');
    await expect(pool.query(`DELETE FROM "${schema}".audit_events`)).rejects.toThrow('append-only');
    await expect(pool.query(`TRUNCATE TABLE "${schema}".audit_events`)).rejects.toThrow(
      /append-only|foreign key/,
    );
    await expect(pool.query(`TRUNCATE TABLE "${schema}".audit_events CASCADE`)).rejects.toThrow(
      'append-only',
    );

    const count = await pool.query<{ count: string }>(
      `SELECT count(*) FROM "${schema}".audit_events WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(count.rows[0]?.count).toBe('1');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".audit_events
           (tenant_id, actor_type, actor_id, action, scope, head_sha)
         VALUES ($1, 'system', 'system', 'review.started', 'repository:audit-tenant/repo', 'main')`,
        [tenantId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('enforces the safety reserve and reservation idempotency at admission', async () => {
    const tenantId = await tenant('ledger-admission-tenant');
    await pool.query(
      `INSERT INTO "${schema}".usage_ledger_accounts
         (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units, safety_reserve_micros)
       VALUES ($1, 100, 10000, 5, 500)`,
      [tenantId],
    );

    await expect(
      pool.query(
        `INSERT INTO "${schema}".usage_reservations
           (tenant_id, account_id, idempotency_key, requested_units, requested_cost_micros)
         SELECT $1, id, 'too-much', 96, 0 FROM "${schema}".usage_ledger_accounts WHERE tenant_id = $1`,
        [tenantId],
      ),
    ).rejects.toThrow('insufficient review units');

    await pool.query(
      `INSERT INTO "${schema}".usage_reservations
         (tenant_id, account_id, idempotency_key, requested_units, requested_cost_micros)
       SELECT $1, id, 'r1', 95, 0 FROM "${schema}".usage_ledger_accounts WHERE tenant_id = $1`,
      [tenantId],
    );

    const idempotentTenant = await tenant('ledger-idempotent-tenant');
    const idempotentAccount = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".usage_ledger_accounts
         (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units, safety_reserve_micros)
       VALUES ($1, 1000, 10000, 5, 500) RETURNING id`,
      [idempotentTenant],
    );
    const idempotentAccountId = idempotentAccount.rows[0]?.id ?? '';
    const firstReservation = await pool.query<{ id: string }>(
      `SELECT "${schema}".reserve_usage($1, $2, NULL::uuid, 'same-key', 10, 0) AS id`,
      [idempotentTenant, idempotentAccountId],
    );
    const secondReservation = await pool.query<{ id: string }>(
      `SELECT "${schema}".reserve_usage($1, $2, NULL::uuid, 'same-key', 10, 0) AS id`,
      [idempotentTenant, idempotentAccountId],
    );
    expect(secondReservation.rows[0]?.id).toBe(firstReservation.rows[0]?.id);

    const count = await pool.query<{ count: string }>(
      `SELECT count(*) FROM "${schema}".usage_reservations WHERE tenant_id = $1`,
      [idempotentTenant],
    );
    expect(count.rows[0]?.count).toBe('1');

    const monetaryTenant = await tenant('ledger-monetary-tenant');
    await pool.query(
      `INSERT INTO "${schema}".usage_ledger_accounts
         (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units, safety_reserve_micros)
       VALUES ($1, 1000, 10000, 0, 500)`,
      [monetaryTenant],
    );
    await expect(
      pool.query(
        `INSERT INTO "${schema}".usage_reservations
           (tenant_id, account_id, idempotency_key, requested_units, requested_cost_micros)
         SELECT $1, id, 'r2', 1, 9501 FROM "${schema}".usage_ledger_accounts WHERE tenant_id = $1`,
        [monetaryTenant],
      ),
    ).rejects.toThrow('insufficient monetary budget');
  });

  it('settles actual usage and releases the unused reserve', async () => {
    const tenantId = await tenant('ledger-settlement-tenant');
    const account = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".usage_ledger_accounts
         (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units, safety_reserve_micros)
       VALUES ($1, 100, 10000, 5, 500) RETURNING id`,
      [tenantId],
    );
    const accountId = account.rows[0]?.id ?? '';
    const reservation = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".usage_reservations
         (tenant_id, account_id, idempotency_key, requested_units, requested_cost_micros)
       VALUES ($1, $2, 'settle-1', 20, 2000) RETURNING id`,
      [tenantId, accountId],
    );
    const reservationId = reservation.rows[0]?.id ?? '';

    await expect(
      pool.query(
        `INSERT INTO "${schema}".usage_events
           (tenant_id, reservation_id, kind, units, cost_micros, idempotency_key)
         VALUES ($1, $2, 'model', 21, 2100, 'overage')`,
        [tenantId, reservationId],
      ),
    ).rejects.toThrow('exceeds reservation');

    await pool.query(
      `INSERT INTO "${schema}".usage_events
         (tenant_id, reservation_id, kind, units, cost_micros, idempotency_key)
       VALUES ($1, $2, 'model', 12, 1200, 'u1'), ($1, $2, 'tool', 3, 300, 'u2')`,
      [tenantId, reservationId],
    );
    await expect(
      pool.query(
        `INSERT INTO "${schema}".usage_events
           (tenant_id, reservation_id, kind, units, cost_micros, idempotency_key)
         VALUES ($1, $2, 'model', 1, 100, 'u1')`,
        [tenantId, reservationId],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    const settlement = await pool.query<{
      settled_units: string;
      settled_cost_micros: string;
      released_units: string;
      released_cost_micros: string;
    }>(
      `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id, currency)
       VALUES ($1, $2, 'USD')
       RETURNING settled_units, settled_cost_micros, released_units, released_cost_micros`,
      [tenantId, reservationId],
    );
    expect(settlement.rows[0]).toEqual({
      settled_units: '15.0000',
      settled_cost_micros: '1500',
      released_units: '5.0000',
      released_cost_micros: '500',
    });

    const balance = await pool.query<{
      review_unit_balance: string;
      monetary_balance_micros: string;
    }>(
      `SELECT review_unit_balance, monetary_balance_micros
       FROM "${schema}".usage_ledger_accounts WHERE id = $1`,
      [accountId],
    );
    expect(balance.rows[0]).toEqual({
      review_unit_balance: '85.0000',
      monetary_balance_micros: '8500',
    });

    const status = await pool.query<{ status: string }>(
      `SELECT status FROM "${schema}".usage_reservations WHERE id = $1`,
      [reservationId],
    );
    expect(status.rows[0]?.status).toBe('settled');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id, currency)
         VALUES ($1, $2, 'USD')`,
        [tenantId, reservationId],
      ),
    ).rejects.toThrow('not open for settlement');

    await expect(
      pool.query(`UPDATE "${schema}".usage_reservations SET status = 'reserved' WHERE id = $1`, [
        reservationId,
      ]),
    ).rejects.toThrow('illegal usage reservation status transition');

    await expect(pool.query(`UPDATE "${schema}".usage_events SET units = 0`)).rejects.toThrow(
      'append-only',
    );
    await expect(pool.query(`DELETE FROM "${schema}".usage_events`)).rejects.toThrow('append-only');
    await expect(
      pool.query(`UPDATE "${schema}".usage_settlements SET settled_units = 0`),
    ).rejects.toThrow('append-only');
  });

  it('records tokens, cache and cost and feeds the ledger per invocation', async () => {
    const tenantId = await tenant('token-accounting-tenant');
    const account = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".usage_ledger_accounts
         (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units, safety_reserve_micros)
       VALUES ($1, 100, 10000, 0, 0) RETURNING id`,
      [tenantId],
    );
    const accountId = account.rows[0]?.id ?? '';
    const reservation = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".usage_reservations
         (tenant_id, account_id, idempotency_key, requested_units, requested_cost_micros)
       VALUES ($1, $2, 'invocation-reserve', 20, 2000) RETURNING id`,
      [tenantId, accountId],
    );
    const reservationId = reservation.rows[0]?.id ?? '';

    const invocation = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".model_invocations
         (tenant_id, reservation_id, provider, model, request_id,
          input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
          cost_micros, billable_units, status, idempotency_key)
       VALUES ($1, $2, 'anthropic', 'claude-sonnet', 'req-1',
               1000, 500, 100, 50, 1200, 12, 'completed', 'inv-1')
       RETURNING id`,
      [tenantId, reservationId],
    );
    const invocationId = invocation.rows[0]?.id ?? '';

    const stored = await pool.query<{
      input_tokens: number;
      output_tokens: number;
      cache_read_tokens: number;
      cache_write_tokens: number;
      cost_micros: string;
      billable_units: string;
    }>(
      `SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
              cost_micros, billable_units
       FROM "${schema}".model_invocations WHERE id = $1`,
      [invocationId],
    );
    expect(stored.rows[0]).toEqual({
      input_tokens: 1000,
      output_tokens: 500,
      cache_read_tokens: 100,
      cache_write_tokens: 50,
      cost_micros: '1200',
      billable_units: '12.0000',
    });

    const usage = await pool.query<{
      units: string;
      cost_micros: string;
      kind: string;
      details: { input_tokens: number; invocation_id: string };
    }>(
      `SELECT units, cost_micros, kind, details
       FROM "${schema}".usage_events WHERE reservation_id = $1`,
      [reservationId],
    );
    expect(usage.rows[0]).toMatchObject({
      units: '12.0000',
      cost_micros: '1200',
      kind: 'model',
    });
    expect(usage.rows[0]?.details).toMatchObject({
      input_tokens: 1000,
      invocation_id: invocationId,
    });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".model_invocations
           (tenant_id, reservation_id, provider, model,
            input_tokens, output_tokens, cost_micros, billable_units, status, idempotency_key)
         VALUES ($1, $2, 'anthropic', 'claude-sonnet', 1, 0, 1, 0.1, 'completed', 'inv-1')`,
        [tenantId, reservationId],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".model_invocations
           (tenant_id, reservation_id, provider, model,
            input_tokens, output_tokens, cost_micros, billable_units, status, idempotency_key)
         VALUES ($1, $2, 'anthropic', 'claude-sonnet', 1, 0, 900, 9, 'completed', 'inv-overage')`,
        [tenantId, reservationId],
      ),
    ).rejects.toThrow('exceeds reservation');

    const count = await pool.query<{ count: string }>(
      `SELECT count(*) FROM "${schema}".usage_events WHERE reservation_id = $1`,
      [reservationId],
    );
    expect(count.rows[0]?.count).toBe('1');

    const settlement = await pool.query<{ settled_units: string; settled_cost_micros: string }>(
      `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id, currency)
       VALUES ($1, $2, 'USD') RETURNING settled_units, settled_cost_micros`,
      [tenantId, reservationId],
    );
    expect(settlement.rows[0]).toEqual({
      settled_units: '12.0000',
      settled_cost_micros: '1200',
    });
  });

  it('stores findings with one owning agent, append-only evidence and dissent', async () => {
    const tenantId = await tenant('finding-tenant');
    const otherTenantId = await tenant('finding-other-tenant');
    const orgId = await organization(tenantId, 11001, 'finding-tenant');
    const installationId = await installation(tenantId, orgId, 11002);
    const repositoryId = await repository(
      tenantId,
      orgId,
      installationId,
      11003,
      'finding-tenant/repo',
    );
    const pullRequestId = await pullRequest(tenantId, repositoryId, 13);
    const headSha = '2'.repeat(40);
    const snapshotId = await commitSnapshot(tenantId, repositoryId, pullRequestId, headSha);
    const runId = await reviewRun(tenantId, repositoryId, pullRequestId, snapshotId, headSha);
    const ownerAgent = await agentManifest('finding-owner');
    const verifierAgent = await agentManifest('finding-verifier');
    const ownerFast = await agentConfiguration(tenantId, repositoryId, ownerAgent, 1, 'fast');
    const ownerDeep = await agentConfiguration(tenantId, repositoryId, ownerAgent, 2, 'deep');
    const verifierConfig = await agentConfiguration(
      tenantId,
      repositoryId,
      verifierAgent,
      1,
      'verifier',
    );
    const ownerFastRun = await reviewRunAgent(tenantId, runId, ownerAgent, ownerFast, 'review');
    const ownerDeepRun = await reviewRunAgent(
      tenantId,
      runId,
      ownerAgent,
      ownerDeep,
      'verification',
    );
    const verifierRun = await reviewRunAgent(
      tenantId,
      runId,
      verifierAgent,
      verifierConfig,
      'verify',
    );

    const client = await pool.connect();
    let findingId = '';
    try {
      await client.query('BEGIN');
      const finding = await client.query<{
        id: string;
        fingerprint: string;
        evidence_level: string;
      }>(
        `INSERT INTO "${schema}".findings
           (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
            title, body, severity, evidence_level, confidence, file_path, line, head_sha)
         VALUES ($1, $2, $3, $4, 'fingerprint-1', 'Unsafe migration',
                 'Dropping a column loses data.', 'blocker', 'test_reproduced', 0.95,
                 'db/migrations/0002.sql', 12, $5)
         RETURNING id, fingerprint, evidence_level`,
        [tenantId, runId, ownerFastRun, ownerAgent, headSha],
      );
      findingId = finding.rows[0]?.id ?? '';
      expect(finding.rows[0]).toMatchObject({
        fingerprint: 'fingerprint-1',
        evidence_level: 'test_reproduced',
      });
      await client.query(
        `INSERT INTO "${schema}".finding_evidence
           (tenant_id, finding_id, source, evidence_level, evidence_tier, summary, details)
         VALUES ($1, $2, 'test', 'test_reproduced', 1,
                 'A failing test reproduced the issue.', '{"command":"pnpm test"}'::jsonb)`,
        [tenantId, findingId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    // A finding cannot claim a level for which no evidence row exists.
    const noEvidenceClient = await pool.connect();
    try {
      await noEvidenceClient.query('BEGIN');
      await noEvidenceClient.query(
        `INSERT INTO "${schema}".findings
           (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
            title, body, severity, evidence_level, confidence, file_path, head_sha)
         VALUES ($1, $2, $3, $4, 'fingerprint-no-evidence', 'No evidence', 'No evidence.',
                 'high', 'runtime_verified', 0.5, 'src/no-evidence.ts', $5)`,
        [tenantId, runId, ownerFastRun, ownerAgent, headSha],
      );
      await expect(noEvidenceClient.query('COMMIT')).rejects.toThrow(
        'requires evidence at level runtime_verified',
      );
    } finally {
      noEvidenceClient.release();
    }

    // Weaker evidence at a different level does not satisfy the finding's level.
    const wrongEvidenceClient = await pool.connect();
    try {
      await wrongEvidenceClient.query('BEGIN');
      const wrongFinding = await wrongEvidenceClient.query<{ id: string }>(
        `INSERT INTO "${schema}".findings
           (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
            title, body, severity, evidence_level, confidence, file_path, head_sha)
         VALUES ($1, $2, $3, $4, 'fingerprint-wrong-evidence', 'Weak evidence',
                 'Only a model assessment exists.', 'high', 'test_reproduced', 0.5,
                 'src/weak.ts', $5)
         RETURNING id`,
        [tenantId, runId, ownerFastRun, ownerAgent, headSha],
      );
      await wrongEvidenceClient.query(
        `INSERT INTO "${schema}".finding_evidence
           (tenant_id, finding_id, source, evidence_level, evidence_tier, summary)
         VALUES ($1, $2, 'model', 'model_inferred', 0, 'Only a model assessment.')`,
        [tenantId, wrongFinding.rows[0]?.id],
      );
      await expect(wrongEvidenceClient.query('COMMIT')).rejects.toThrow(
        'requires evidence at level test_reproduced',
      );
    } finally {
      wrongEvidenceClient.release();
    }

    await expect(
      pool.query(
        `INSERT INTO "${schema}".findings
           (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
            title, body, severity, evidence_level, confidence, file_path, head_sha)
         VALUES ($1, $2, $3, $4, 'fingerprint-1', 'Duplicate', 'Duplicate finding.', 'high',
                 'model_inferred', 0.5, 'src/a.ts', $5)`,
        [tenantId, runId, ownerFastRun, ownerAgent, headSha],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".findings
           (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
            title, body, severity, evidence_level, confidence, file_path, head_sha)
         VALUES ($1, $2, $3, $4, 'fingerprint-2', 'Old level', 'Old level.', 'high',
                 'tool_verified', 0.5, 'src/a.ts', $5)`,
        [tenantId, runId, ownerFastRun, ownerAgent, headSha],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".findings
           (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
            title, body, severity, evidence_level, confidence, file_path, head_sha)
         VALUES ($1, $2, $3, $4, 'fingerprint-3', 'Wrong SHA', 'Wrong SHA.', 'high',
                 'test_reproduced', 0.5, 'src/a.ts', $5)`,
        [tenantId, runId, ownerFastRun, ownerAgent, '3'.repeat(40)],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    // The run agent belongs to a different manifest than the one claimed here.
    await expect(
      pool.query(
        `INSERT INTO "${schema}".findings
           (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
            title, body, severity, evidence_level, confidence, file_path, head_sha)
         VALUES ($1, $2, $3, '00000000-0000-0000-0000-000000000000'::uuid,
                 'fingerprint-owning-manifest-mismatch', 'Owning manifest mismatch',
                 'The claimed manifest does not own this run agent.', 'high',
                 'test_reproduced', 0.5, 'src/a.ts', $4)`,
        [tenantId, runId, ownerFastRun, headSha],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".finding_evidence
           (tenant_id, finding_id, source, evidence_level, evidence_tier, summary)
         VALUES ($1, $2, 'model', 'runtime_verified', 0, 'Mismatched source and level.')`,
        [tenantId, findingId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await pool.query(
      `INSERT INTO "${schema}".finding_votes
         (tenant_id, finding_id, review_run_id, review_run_agent_id, agent_manifest_id,
          idempotency_key, vote, severity, evidence_level, confidence, rationale)
       VALUES ($1, $2, $8, $3, $4, 'vote-1', 'agree', 'blocker', 'test_reproduced', 0.9,
               'The test fails.'),
              ($1, $2, $8, $5, $4, 'vote-2', 'disagree', 'medium', 'model_inferred', 0.6,
               'The deep model says the path is unused.'),
              ($1, $2, $8, $6, $7, 'vote-3', 'abstain', 'medium', 'model_inferred', 0.5,
               'The verifier cannot reproduce it.')`,
      [
        tenantId,
        findingId,
        ownerFastRun,
        ownerAgent,
        ownerDeepRun,
        verifierRun,
        verifierAgent,
        runId,
      ],
    );

    const votes = await pool.query<{
      vote: string;
      agent_manifest_id: string;
      model_alias: string;
    }>(
      `SELECT finding_vote.vote, finding_vote.agent_manifest_id, configuration.model_alias
       FROM "${schema}".finding_votes AS finding_vote
       JOIN "${schema}".review_run_agents AS run_agent
         ON run_agent.id = finding_vote.review_run_agent_id
       JOIN "${schema}".agent_configurations AS configuration
         ON configuration.id = run_agent.configuration_id
       WHERE finding_vote.tenant_id = $1 AND finding_vote.finding_id = $2
       ORDER BY finding_vote.idempotency_key`,
      [tenantId, findingId],
    );
    expect(votes.rows).toEqual([
      { vote: 'agree', agent_manifest_id: ownerAgent, model_alias: 'fast' },
      { vote: 'disagree', agent_manifest_id: ownerAgent, model_alias: 'deep' },
      { vote: 'abstain', agent_manifest_id: verifierAgent, model_alias: 'verifier' },
    ]);

    // Cross-tenant references are rejected even with a valid finding UUID.
    await expect(
      pool.query(
        `INSERT INTO "${schema}".finding_votes
           (tenant_id, finding_id, review_run_id, review_run_agent_id, agent_manifest_id,
            idempotency_key, vote, severity, evidence_level, confidence, rationale)
         VALUES ($1, $2, $5, $3, $4, 'vote-cross-tenant', 'agree', 'blocker',
                 'test_reproduced', 0.9, 'Cross tenant.')`,
        [otherTenantId, findingId, ownerFastRun, ownerAgent, runId],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    const otherPullRequestId = await pullRequest(tenantId, repositoryId, 14);
    const otherHeadSha = '4'.repeat(40);
    const otherSnapshotId = await commitSnapshot(
      tenantId,
      repositoryId,
      otherPullRequestId,
      otherHeadSha,
    );
    const otherRunId = await reviewRun(
      tenantId,
      repositoryId,
      otherPullRequestId,
      otherSnapshotId,
      otherHeadSha,
    );
    const otherRunAgent = await reviewRunAgent(
      tenantId,
      otherRunId,
      ownerAgent,
      ownerFast,
      'review',
    );

    // A vote cannot borrow an agent execution from a different review run.
    await expect(
      pool.query(
        `INSERT INTO "${schema}".finding_votes
           (tenant_id, finding_id, review_run_id, review_run_agent_id, agent_manifest_id,
            idempotency_key, vote, severity, evidence_level, confidence, rationale)
         VALUES ($1, $2, $3, $4, $5, 'vote-cross-run', 'agree', 'blocker',
                 'test_reproduced', 0.9, 'Cross run.')`,
        [tenantId, findingId, runId, otherRunAgent, ownerAgent],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    // One execution contributes at most one assessment to a finding.
    await expect(
      pool.query(
        `INSERT INTO "${schema}".finding_votes
           (tenant_id, finding_id, review_run_id, review_run_agent_id, agent_manifest_id,
            idempotency_key, vote, severity, evidence_level, confidence, rationale)
         VALUES ($1, $2, $3, $4, $5, 'vote-duplicate-execution', 'agree', 'blocker',
                 'test_reproduced', 0.9, 'Duplicate execution.')`,
        [tenantId, findingId, runId, ownerFastRun, ownerAgent],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    await pool.query(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, from_status, to_status, actor_type, actor_id, reason)
       VALUES ($1, $2, 'consensus_reached', 'open', 'open', 'agent', 'arbiter',
               'The verifier abstained.')`,
      [tenantId, findingId],
    );

    const decision = await pool.query<{
      revision: number;
      outcome: string;
      votes_against: number;
    }>(
      `INSERT INTO "${schema}".consensus_decisions
         (tenant_id, finding_id, review_run_id, outcome, severity, evidence_level, confidence,
          votes_for, votes_against, votes_abstain, rationale, decided_by)
       VALUES ($1, $2, $3, 'inconclusive', 'blocker', 'test_reproduced', 0.9, 1, 1, 1,
               'The verifier abstained.', 'arbiter')
       RETURNING revision, outcome, votes_against`,
      [tenantId, findingId, runId],
    );
    expect(decision.rows[0]).toEqual({
      revision: 1,
      outcome: 'inconclusive',
      votes_against: 1,
    });

    // A later decision is revision 2, not a rewrite of revision 1.
    const revised = await pool.query<{ revision: number }>(
      `INSERT INTO "${schema}".consensus_decisions
         (tenant_id, finding_id, review_run_id, outcome, severity, evidence_level, confidence,
          votes_for, votes_against, votes_abstain, rationale, decided_by)
       VALUES ($1, $2, $3, 'accepted', 'blocker', 'test_reproduced', 0.9, 1, 1, 1,
               'A second decision.', 'arbiter')
       RETURNING revision`,
      [tenantId, findingId, runId],
    );
    expect(revised.rows[0]?.revision).toBe(2);

    const survivingVotes = await pool.query<{ count: string }>(
      `SELECT count(*) FROM "${schema}".finding_votes
       WHERE tenant_id = $1 AND finding_id = $2`,
      [tenantId, findingId],
    );
    expect(survivingVotes.rows[0]?.count).toBe('3');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".consensus_decisions
           (tenant_id, finding_id, review_run_id, outcome, severity, evidence_level, confidence,
            votes_for, votes_against, votes_abstain, rationale, decided_by)
         VALUES ($1, $2, $3, 'accepted', 'blocker', 'test_reproduced', 0.9, 99, 99, 0,
                 'Unsupported counts.', 'arbiter')`,
        [tenantId, findingId, runId],
      ),
    ).rejects.toThrow('consensus vote counts do not match stored votes');

    // A manifest referenced only by a vote is immutable too.
    await expect(
      pool.query(`UPDATE "${schema}".agent_manifests SET document = '{}'::jsonb WHERE id = $1`, [
        verifierAgent,
      ]),
    ).rejects.toThrow('immutable');

    await expect(
      pool.query(`UPDATE "${schema}".agent_manifests SET document = '{}'::jsonb WHERE id = $1`, [
        ownerAgent,
      ]),
    ).rejects.toThrow('immutable');

    // A manifest referenced only by a model invocation is immutable too.
    const invocationAgent = await agentManifest('finding-invocation');
    const ledger = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".usage_ledger_accounts
         (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units, safety_reserve_micros)
       VALUES ($1, 100, 1000, 0, 0) RETURNING id`,
      [tenantId],
    );
    const ledgerId = ledger.rows[0]?.id ?? '';
    const reservation = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".usage_reservations
         (tenant_id, account_id, review_run_id, idempotency_key, requested_units, requested_cost_micros)
       VALUES ($1, $2, $3, 'finding-invocation', 10, 0) RETURNING id`,
      [tenantId, ledgerId, runId],
    );
    const reservationId = reservation.rows[0]?.id ?? '';
    const invocation = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".model_invocations
         (tenant_id, reservation_id, review_run_id, agent_manifest_id, provider, model,
          input_tokens, output_tokens, cost_micros, billable_units, status, idempotency_key)
       VALUES ($1, $2, $3, $4, 'anthropic', 'claude-sonnet', 10, 10, 0, 1, 'completed',
               'finding-invocation') RETURNING id`,
      [tenantId, reservationId, runId, invocationAgent],
    );
    const invocationId = invocation.rows[0]?.id ?? '';
    await expect(
      pool.query(`UPDATE "${schema}".agent_manifests SET document = '{}'::jsonb WHERE id = $1`, [
        invocationAgent,
      ]),
    ).rejects.toThrow('immutable');

    // The optional invocation link must belong to the same review run. Its agent
    // manifest is advisory within that run; the vote's own manifest is authoritative.
    const sharedInvocationAgent = await agentManifest('finding-shared-invocation');
    const sharedInvocationConfig = await agentConfiguration(
      tenantId,
      repositoryId,
      sharedInvocationAgent,
      1,
      'shared',
    );
    const sharedInvocationRun = await reviewRunAgent(
      tenantId,
      runId,
      sharedInvocationAgent,
      sharedInvocationConfig,
      'invoke',
    );

    const otherRunReservation = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".usage_reservations
         (tenant_id, account_id, review_run_id, idempotency_key, requested_units,
          requested_cost_micros)
       VALUES ($1, $2, $3, 'finding-invocation-other-run', 10, 0) RETURNING id`,
      [tenantId, ledgerId, otherRunId],
    );
    const otherRunReservationId = otherRunReservation.rows[0]?.id ?? '';
    const otherRunInvocation = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".model_invocations
         (tenant_id, reservation_id, review_run_id, agent_manifest_id, provider, model,
          input_tokens, output_tokens, cost_micros, billable_units, status, idempotency_key)
       VALUES ($1, $2, $3, $4, 'anthropic', 'claude-sonnet', 1, 1, 0, 1, 'completed',
               'finding-invocation-other-run') RETURNING id`,
      [tenantId, otherRunReservationId, otherRunId, invocationAgent],
    );
    const otherRunInvocationId = otherRunInvocation.rows[0]?.id ?? '';

    const nullRunInvocation = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".model_invocations
         (tenant_id, reservation_id, review_run_id, agent_manifest_id, provider, model,
          input_tokens, output_tokens, cost_micros, billable_units, status, idempotency_key)
       VALUES ($1, $2, NULL, $3, 'anthropic', 'claude-sonnet', 1, 1, 0, 1, 'completed',
               'finding-invocation-null-run') RETURNING id`,
      [tenantId, reservationId, invocationAgent],
    );
    const nullRunInvocationId = nullRunInvocation.rows[0]?.id ?? '';

    const insertLinkedVote = (idempotencyKey: string, linkedInvocationId: string) =>
      pool.query(
        `INSERT INTO "${schema}".finding_votes
           (tenant_id, finding_id, review_run_id, review_run_agent_id, agent_manifest_id,
            model_invocation_id, idempotency_key, vote, severity, evidence_level, confidence,
            rationale)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'agree', 'blocker', 'test_reproduced', 0.9,
                 'The invocation informed this assessment.')`,
        [
          tenantId,
          findingId,
          runId,
          sharedInvocationRun,
          sharedInvocationAgent,
          linkedInvocationId,
          idempotencyKey,
        ],
      );

    await expect(
      insertLinkedVote('vote-invocation-cross-run', otherRunInvocationId),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      insertLinkedVote('vote-invocation-null-run', nullRunInvocationId),
    ).rejects.toMatchObject({ code: '23503' });

    // Same run, different invocation agent: accepted, because the invocation link is
    // advisory within the run and the vote's own manifest remains authoritative.
    const linkedVote = await insertLinkedVote('vote-invocation-same-run', invocationId);
    expect(linkedVote.rowCount).toBe(1);

    // Evidence, votes, resolution events and consensus decisions are append-only.
    await expect(
      pool.query(`UPDATE "${schema}".finding_evidence SET summary = 'edited'`),
    ).rejects.toThrow('append-only');
    await expect(pool.query(`DELETE FROM "${schema}".finding_votes`)).rejects.toThrow(
      'append-only',
    );
    await expect(pool.query(`TRUNCATE TABLE "${schema}".resolution_events`)).rejects.toThrow(
      'append-only',
    );
    await expect(
      pool.query(`UPDATE "${schema}".consensus_decisions SET outcome = 'accepted'`),
    ).rejects.toThrow('append-only');

    await expect(
      pool.query(`UPDATE "${schema}".findings SET fingerprint = 'changed' WHERE id = $1`, [
        findingId,
      ]),
    ).rejects.toThrow('identity is immutable');

    await expect(
      pool.query(`UPDATE "${schema}".findings SET created_at = now() WHERE id = $1`, [findingId]),
    ).rejects.toThrow('identity is immutable');

    // Append-only history is retained; a tenant with findings cannot be hard-deleted.
    await expect(
      pool.query(`DELETE FROM "${schema}".tenants WHERE id = $1`, [tenantId]),
    ).rejects.toThrow(/append-only|foreign key|violates/);
  });

  it('retains a finding when a finding-only tenant is hard-deleted', async () => {
    const tenantId = await tenant('finding-retention-tenant');
    const orgId = await organization(tenantId, 11004, 'finding-retention-tenant');
    const installationId = await installation(tenantId, orgId, 11005);
    const repositoryId = await repository(
      tenantId,
      orgId,
      installationId,
      11006,
      'finding-retention-tenant/repo',
    );
    const pullRequestId = await pullRequest(tenantId, repositoryId, 17);
    const headSha = '9'.repeat(40);
    const snapshotId = await commitSnapshot(tenantId, repositoryId, pullRequestId, headSha);
    const runId = await reviewRun(tenantId, repositoryId, pullRequestId, snapshotId, headSha);
    const agent = await agentManifest('finding-retention-agent');
    const configuration = await agentConfiguration(tenantId, repositoryId, agent, 1, 'fast');
    const runAgent = await reviewRunAgent(tenantId, runId, agent, configuration, 'review');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const finding = await client.query<{ id: string }>(
        `INSERT INTO "${schema}".findings
           (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
            title, body, severity, evidence_level, confidence, file_path, head_sha)
         VALUES ($1, $2, $3, $4, 'retention-fingerprint', 'Retained finding',
                 'A finding retained before tenant deletion.', 'high', 'model_inferred',
                 0.5, 'src/retention.ts', $5)
         RETURNING id`,
        [tenantId, runId, runAgent, agent, headSha],
      );
      await client.query(
        `INSERT INTO "${schema}".finding_evidence
           (tenant_id, finding_id, source, evidence_level, evidence_tier, summary)
         VALUES ($1, $2, 'model', 'model_inferred', 0, 'A model assessment.')`,
        [tenantId, finding.rows[0]?.id],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const findingTenantFk = await pool.query<{ confdeltype: string }>(
      `SELECT confdeltype
         FROM pg_constraint
        WHERE conrelid = '"${schema}".findings'::regclass
          AND confrelid = '"${schema}".tenants'::regclass
          AND contype = 'f'`,
    );
    expect(findingTenantFk.rows[0]?.confdeltype).toBe('r');

    const controlTenantId = await tenant('finding-retention-control');
    expect(
      (await pool.query(`DELETE FROM "${schema}".tenants WHERE id = $1`, [controlTenantId]))
        .rowCount,
    ).toBe(1);
    await expect(
      pool.query(`DELETE FROM "${schema}".tenants WHERE id = $1`, [tenantId]),
    ).rejects.toMatchObject({ code: '23503', constraint: 'findings_tenant_id_fkey' });

    const remaining = await pool.query<{ count: string }>(
      `SELECT count(*) FROM "${schema}".findings WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(remaining.rows[0]?.count).toBe('1');
  });

  it('stores publications, checks, feedback, suppressions and overrides', async () => {
    const tenantId = await tenant('publication-tenant');
    const otherTenantId = await tenant('publication-other-tenant');
    const orgId = await organization(tenantId, 12001, 'publication-tenant');
    const installationId = await installation(tenantId, orgId, 12002);
    const repositoryId = await repository(
      tenantId,
      orgId,
      installationId,
      12003,
      'publication-tenant/repo',
    );
    const pullRequestId = await pullRequest(tenantId, repositoryId, 15);
    const headSha = '5'.repeat(40);
    const snapshotId = await commitSnapshot(tenantId, repositoryId, pullRequestId, headSha);
    const runId = await reviewRun(tenantId, repositoryId, pullRequestId, snapshotId, headSha);

    const audit = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".audit_events
         (tenant_id, actor_type, actor_id, action, scope, resource_type, resource_id, head_sha)
       VALUES ($1, 'user', 'moderator', 'finding.suppress', 'repository:publication-tenant/repo',
               'finding', 'fingerprint-1', $2)
       RETURNING id`,
      [tenantId, headSha],
    );
    const auditEventId = audit.rows[0]?.id ?? '';

    const publication = await pool.query<{ id: string; kind: string; state: string }>(
      `INSERT INTO "${schema}".github_publications
         (tenant_id, review_run_id, repository_id, pull_request_id, head_sha, kind,
          external_id, state, idempotency_key, published_at)
       VALUES ($1, $2, $3, $4, $5, 'review', 'pub_1', 'published', 'publication-1', now())
       RETURNING id, kind, state`,
      [tenantId, runId, repositoryId, pullRequestId, headSha],
    );
    const publicationId = publication.rows[0]?.id ?? '';
    expect(publication.rows[0]).toMatchObject({ kind: 'review', state: 'published' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".github_publications
           (tenant_id, review_run_id, repository_id, pull_request_id, head_sha, kind,
            idempotency_key)
         VALUES ($1, $2, $3, $4, $5, 'review', 'publication-1')`,
        [tenantId, runId, repositoryId, pullRequestId, headSha],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".github_publications
           (tenant_id, review_run_id, repository_id, pull_request_id, head_sha, kind,
            idempotency_key)
         VALUES ($1, $2, $3, $4, $5, 'review', 'publication-wrong-sha')`,
        [tenantId, runId, repositoryId, pullRequestId, '6'.repeat(40)],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".github_publications
           (tenant_id, review_run_id, repository_id, pull_request_id, head_sha, kind,
            idempotency_key, body)
         VALUES ($1, $2, $3, $4, $5, 'review', 'oversized-body', repeat('x', 65536))`,
        [tenantId, runId, repositoryId, pullRequestId, headSha],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".github_publications
           (tenant_id, review_run_id, repository_id, pull_request_id, head_sha, kind,
            idempotency_key, payload)
         VALUES ($1, $2, $3, $4, $5, 'review', 'oversized-payload',
                 jsonb_build_object('x', repeat('y', 1048577)))`,
        [tenantId, runId, repositoryId, pullRequestId, headSha],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    const bodyAtLimit = await pool.query<{ length: number }>(
      `INSERT INTO "${schema}".github_publications
         (tenant_id, review_run_id, repository_id, pull_request_id, head_sha, kind,
          idempotency_key, body)
       VALUES ($1, $2, $3, $4, $5, 'review', 'body-at-limit', repeat('x', 65535))
       RETURNING char_length(body) AS length`,
      [tenantId, runId, repositoryId, pullRequestId, headSha],
    );
    expect(bodyAtLimit.rows[0]?.length).toBe(65535);

    const payloadAtLimit = await pool.query<{ size: number }>(
      `INSERT INTO "${schema}".github_publications
         (tenant_id, review_run_id, repository_id, pull_request_id, head_sha, kind,
          idempotency_key, payload)
       VALUES ($1, $2, $3, $4, $5, 'review', 'payload-at-limit',
               jsonb_build_object('x', repeat('y',
                 1048576 - octet_length(jsonb_build_object('x', '')::text))))
       RETURNING octet_length(payload::text) AS size`,
      [tenantId, runId, repositoryId, pullRequestId, headSha],
    );
    expect(payloadAtLimit.rows[0]?.size).toBe(1048576);

    const check = await pool.query<{ id: string; status: string; conclusion: string }>(
      `INSERT INTO "${schema}".review_checks
         (tenant_id, review_run_id, publication_id, name, head_sha, status, conclusion)
       VALUES ($1, $2, $3, 'CompleteTech Review', $4, 'completed', 'success')
       RETURNING id, status, conclusion`,
      [tenantId, runId, publicationId, headSha],
    );
    expect(check.rows[0]).toMatchObject({ status: 'completed', conclusion: 'success' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".review_checks
           (tenant_id, review_run_id, publication_id, name, head_sha, status, conclusion)
         VALUES ($1, $2, $3, 'CompleteTech Review', $4, 'completed', 'success')`,
        [tenantId, runId, publicationId, headSha],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".review_checks
           (tenant_id, review_run_id, name, head_sha, status)
         VALUES ($1, $2, 'No conclusion', $3, 'completed')`,
        [tenantId, runId, headSha],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".review_checks
           (tenant_id, review_run_id, name, head_sha, status, conclusion)
         VALUES ($1, $2, 'Premature conclusion', $3, 'queued', 'success')`,
        [tenantId, runId, headSha],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    const staleCheck = await pool.query<{ conclusion: string }>(
      `INSERT INTO "${schema}".review_checks
         (tenant_id, review_run_id, publication_id, name, head_sha, status, conclusion)
       VALUES ($1, $2, $3, 'Stale check', $4, 'completed', 'stale')
       RETURNING conclusion`,
      [tenantId, runId, publicationId, headSha],
    );
    expect(staleCheck.rows[0]?.conclusion).toBe('stale');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".review_checks
           (tenant_id, review_run_id, name, head_sha, status, conclusion)
         VALUES ($1, $2, 'Stale before completion', $3, 'queued', 'stale')`,
        [tenantId, runId, headSha],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    const ownerAgent = await agentManifest('publication-owner');
    const configurationId = await agentConfiguration(tenantId, repositoryId, ownerAgent, 1, 'deep');
    const runAgentId = await reviewRunAgent(tenantId, runId, ownerAgent, configurationId, 'review');
    const findingClient = await pool.connect();
    let findingId!: string;
    try {
      await findingClient.query('BEGIN');
      const finding = await findingClient.query<{ id: string }>(
        `INSERT INTO "${schema}".findings
           (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
            title, body, severity, evidence_level, confidence, file_path, line, head_sha)
         VALUES ($1, $2, $3, $4, 'publication-fingerprint', 'Publication finding',
                 'A finding used for feedback and override tests.', 'high',
                 'test_reproduced', 0.9, 'src/publication.ts', 3, $5)
         RETURNING id`,
        [tenantId, runId, runAgentId, ownerAgent, headSha],
      );
      findingId = finding.rows[0]?.id ?? '';
      await findingClient.query(
        `INSERT INTO "${schema}".finding_evidence
           (tenant_id, finding_id, source, evidence_level, evidence_tier, summary)
         VALUES ($1, $2, 'test', 'test_reproduced', 1, 'A test reproduced it.')`,
        [tenantId, findingId],
      );
      await findingClient.query('COMMIT');
    } catch (error) {
      await findingClient.query('ROLLBACK');
      throw error;
    } finally {
      findingClient.release();
    }

    await pool.query(
      `INSERT INTO "${schema}".feedback_signals
         (tenant_id, review_run_id, finding_id, publication_id, signal, actor_type, actor_id,
          comment, idempotency_key)
       VALUES ($1, $4, $2, $3, 'thumbs_up', 'user', 'developer', 'Useful finding.', 'feedback-1')`,
      [tenantId, findingId, publicationId, runId],
    );

    await expect(
      pool.query(`UPDATE "${schema}".feedback_signals SET signal = 'thumbs_down'`),
    ).rejects.toThrow('append-only');

    const otherHeadSha = '8'.repeat(40);
    const otherSnapshotId = await commitSnapshot(
      tenantId,
      repositoryId,
      pullRequestId,
      otherHeadSha,
    );
    const otherRunId = await reviewRun(
      tenantId,
      repositoryId,
      pullRequestId,
      otherSnapshotId,
      otherHeadSha,
    );
    const otherPublication = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".github_publications
         (tenant_id, review_run_id, repository_id, pull_request_id, head_sha, kind,
          idempotency_key)
       VALUES ($1, $2, $3, $4, $5, 'review', 'publication-other-run')
       RETURNING id`,
      [tenantId, otherRunId, repositoryId, pullRequestId, otherHeadSha],
    );
    const otherPublicationId = otherPublication.rows[0]?.id ?? '';

    await expect(
      pool.query(
        `INSERT INTO "${schema}".feedback_signals
           (tenant_id, review_run_id, finding_id, publication_id, signal, actor_type, actor_id,
            idempotency_key)
         VALUES ($1, $2, $3, $4, 'thumbs_up', 'user', 'developer', 'feedback-cross-run')`,
        [tenantId, runId, findingId, otherPublicationId],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    const suppression = await pool.query<{
      id: string;
      expires_at: Date;
      revoked_at: Date | null;
    }>(
      `INSERT INTO "${schema}".suppressions
         (tenant_id, fingerprint, scope, reason, created_by, audit_event_id, expires_at)
       VALUES ($1, 'publication-fingerprint', 'fingerprint', 'Known false positive',
               'moderator', $2, now() + interval '7 days')
       RETURNING id, expires_at, revoked_at`,
      [tenantId, auditEventId],
    );
    const suppressionId = suppression.rows[0]?.id ?? '';
    expect(suppression.rows[0]?.expires_at).toBeInstanceOf(Date);
    expect(suppression.rows[0]?.revoked_at).toBeNull();

    await expect(
      pool.query(
        `UPDATE "${schema}".suppressions SET idempotency_key = 'rewritten-key' WHERE id = $1`,
        [suppressionId],
      ),
    ).rejects.toThrow('immutable');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".suppressions
           (tenant_id, fingerprint, scope, reason, created_by, audit_event_id, expires_at)
         VALUES ($1, 'expired', 'fingerprint', 'Expired', 'moderator', $2,
                 now() - interval '1 day')`,
        [tenantId, auditEventId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".suppressions
           (tenant_id, fingerprint, scope, reason, created_by, audit_event_id, expires_at,
            created_at)
         VALUES ($1, 'negative-infinite-created', 'fingerprint', 'Infinite created', 'moderator', $2,
                 now() + interval '7 days', '-infinity'::timestamptz)`,
        [tenantId, auditEventId],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'suppressions_created_at_check' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".suppressions
           (tenant_id, fingerprint, scope, reason, created_by, audit_event_id, expires_at)
         VALUES ($1, 'infinite', 'fingerprint', 'Infinite', 'moderator', $2,
                 'infinity'::timestamptz)`,
        [tenantId, auditEventId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".suppressions
           (tenant_id, fingerprint, scope, reason, created_by, audit_event_id, expires_at,
            created_at)
         VALUES ($1, 'infinite-created', 'fingerprint', 'Infinite created', 'moderator', $2,
                 now() + interval '7 days', 'infinity'::timestamptz)`,
        [tenantId, auditEventId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".suppressions
           (tenant_id, repository_id, rule_key, scope, reason, created_by, audit_event_id,
            expires_at)
         VALUES ($1, $2, 'security/no-eval', 'rule', 'Conflicting target', 'moderator', $3,
                 now() + interval '7 days')`,
        [tenantId, repositoryId, auditEventId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".suppressions
           (tenant_id, fingerprint, scope, reason, created_by, audit_event_id, expires_at)
         VALUES ($1, 'no-audit', 'fingerprint', 'No audit', 'moderator',
                 '00000000-0000-0000-0000-000000000000'::uuid, now() + interval '7 days')`,
        [tenantId],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".suppressions
           (tenant_id, repository_id, scope, reason, created_by, audit_event_id, expires_at)
         VALUES ($1, $2, 'repository', 'Cross tenant', 'moderator', $3,
                 now() + interval '7 days')`,
        [otherTenantId, repositoryId, auditEventId],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    await expect(
      pool.query(
        `UPDATE "${schema}".suppressions
            SET revoked_at = 'infinity'::timestamptz
          WHERE id = $1`,
        [suppressionId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await pool.query(
      `UPDATE "${schema}".suppressions SET revoked_at = clock_timestamp() WHERE id = $1`,
      [suppressionId],
    );
    await expect(
      pool.query(`UPDATE "${schema}".suppressions SET revoked_at = NULL WHERE id = $1`, [
        suppressionId,
      ]),
    ).rejects.toThrow('already revoked');
    await expect(
      pool.query(`UPDATE "${schema}".suppressions SET reason = 'changed' WHERE id = $1`, [
        suppressionId,
      ]),
    ).rejects.toThrow('immutable');
    await expect(
      pool.query(`UPDATE "${schema}".suppressions SET id = gen_random_uuid() WHERE id = $1`, [
        suppressionId,
      ]),
    ).rejects.toThrow('immutable');
    await expect(
      pool.query(`DELETE FROM "${schema}".suppressions WHERE id = $1`, [suppressionId]),
    ).rejects.toThrow('retained');
    await expect(pool.query(`TRUNCATE TABLE "${schema}".suppressions`)).rejects.toThrow('retained');
    await expect(pool.query(`TRUNCATE TABLE "${schema}".feedback_signals`)).rejects.toThrow(
      'append-only',
    );

    const overrideAudit = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".audit_events
         (tenant_id, actor_type, actor_id, action, scope, resource_type, resource_id, head_sha)
       VALUES ($1, 'user', 'moderator', 'finding.override', 'finding', 'finding', $2, $3)
       RETURNING id`,
      [tenantId, findingId, headSha],
    );
    const overrideAuditId = overrideAudit.rows[0]?.id ?? '';

    const override = await pool.query<{
      actor_id: string;
      reason: string;
      scope: string;
      head_sha: string;
    }>(
      `INSERT INTO "${schema}".overrides
         (tenant_id, review_run_id, finding_id, actor_type, actor_id, reason, scope, head_sha,
          audit_event_id)
       VALUES ($1, $3, $2, 'user', 'moderator', 'Accepted risk', 'finding', $4, $5)
       RETURNING actor_id, reason, scope, head_sha`,
      [tenantId, findingId, runId, headSha, overrideAuditId],
    );
    expect(override.rows[0]).toEqual({
      actor_id: 'moderator',
      reason: 'Accepted risk',
      scope: 'finding',
      head_sha: headSha,
    });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".overrides
           (tenant_id, review_run_id, finding_id, actor_type, actor_id, reason, scope, head_sha)
         VALUES ($1, $3, $2, 'user', 'moderator', 'No audit', 'finding', $4)`,
        [tenantId, findingId, runId, headSha],
      ),
    ).rejects.toMatchObject({ code: '23502' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".overrides
           (tenant_id, review_run_id, finding_id, actor_type, actor_id, reason, scope, head_sha,
            audit_event_id)
         VALUES ($1, $2, $3, 'user', 'moderator', 'Wrong SHA', 'finding', $4, $5)`,
        [tenantId, runId, findingId, '6'.repeat(40), overrideAuditId],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    await pool.query(
      `INSERT INTO "${schema}".overrides
         (tenant_id, review_run_id, finding_id, rule_key, actor_type, actor_id, reason,
          scope, head_sha, audit_event_id)
       VALUES ($1, $2, $3, 'security/no-eval', 'user', 'moderator', 'Rule override',
               'rule', $4, $5)`,
      [tenantId, runId, findingId, headSha, overrideAuditId],
    );

    for (const scope of ['rule', 'repository', 'policy'] as const) {
      await expect(
        pool.query(
          `INSERT INTO "${schema}".overrides
             (tenant_id, review_run_id, finding_id, actor_type, actor_id, reason, scope,
              head_sha, audit_event_id)
           VALUES ($1, $2, $3, 'user', 'moderator', 'Missing target', $4, $5, $6)`,
          [tenantId, runId, findingId, scope, headSha, overrideAuditId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    }

    const conflictingOverrides: ReadonlyArray<readonly [string, string, readonly unknown[]]> = [
      ['rule', 'rule_key, repository_id', ['security/no-eval', repositoryId]],
      ['repository', 'repository_id, policy_ref', [repositoryId, 'policy:security']],
      ['policy', 'policy_ref, rule_key', ['policy:security', 'security/no-eval']],
      ['finding', 'rule_key', ['security/no-eval']],
    ];
    for (const [scope, columns, values] of conflictingOverrides) {
      const placeholders = values.map((_, index) => `$${index + 7}`).join(', ');
      await expect(
        pool.query(
          `INSERT INTO "${schema}".overrides
             (tenant_id, review_run_id, finding_id, actor_type, actor_id, reason, scope,
              head_sha, audit_event_id, ${columns})
           VALUES ($1, $2, $3, 'user', 'moderator', 'Conflicting target', $4, $5, $6,
                   ${placeholders})`,
          [tenantId, runId, findingId, scope, headSha, overrideAuditId, ...values],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    }

    await expect(
      pool.query(
        `INSERT INTO "${schema}".overrides
           (tenant_id, review_run_id, finding_id, actor_type, actor_id, reason, scope, head_sha,
            audit_event_id)
         VALUES ($1, $2, $3, 'user', 'moderator', 'Missing SHA', 'finding', 'main', $4)`,
        [tenantId, runId, findingId, overrideAuditId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(pool.query(`UPDATE "${schema}".overrides SET reason = 'changed'`)).rejects.toThrow(
      'append-only',
    );
    await expect(pool.query(`TRUNCATE TABLE "${schema}".overrides`)).rejects.toThrow('append-only');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".overrides
           (tenant_id, review_run_id, finding_id, actor_type, actor_id, reason, scope, head_sha,
            audit_event_id)
         VALUES ($1, $3, $2, 'user', 'moderator', 'Cross tenant', 'finding', $4, $5)`,
        [otherTenantId, findingId, runId, headSha, overrideAuditId],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    // A fully valid override row from another tenant is still rejected when it is
    // labelled with this tenant.
    const otherOrgId = await organization(otherTenantId, 19001, 'other-override-tenant');
    const otherInstallationId = await installation(otherTenantId, otherOrgId, 19002);
    const otherRepositoryId = await repository(
      otherTenantId,
      otherOrgId,
      otherInstallationId,
      19003,
      'other/override-repo',
    );
    const otherPullRequestId = await pullRequest(otherTenantId, otherRepositoryId, 91);
    const otherTenantHeadSha = '9'.repeat(40);
    const otherTenantSnapshotId = await commitSnapshot(
      otherTenantId,
      otherRepositoryId,
      otherPullRequestId,
      otherTenantHeadSha,
    );
    const otherTenantRunId = await reviewRun(
      otherTenantId,
      otherRepositoryId,
      otherPullRequestId,
      otherTenantSnapshotId,
      otherTenantHeadSha,
    );
    const otherAgent = await agentManifest('other-override-agent');
    const otherConfigurationId = await agentConfiguration(
      otherTenantId,
      otherRepositoryId,
      otherAgent,
      1,
      'deep',
    );
    const otherRunAgent = await reviewRunAgent(
      otherTenantId,
      otherTenantRunId,
      otherAgent,
      otherConfigurationId,
      'review',
    );
    const otherFindingClient = await pool.connect();
    let otherFindingId!: string;
    try {
      await otherFindingClient.query('BEGIN');
      const otherFinding = await otherFindingClient.query<{ id: string }>(
        `INSERT INTO "${schema}".findings
           (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
            title, body, severity, evidence_level, confidence, file_path, line, head_sha)
         VALUES ($1, $2, $3, $4, 'other-override-fingerprint', 'Other tenant finding',
                 'A finding owned by the other tenant.', 'high', 'test_reproduced', 0.9,
                 'src/other.ts', 1, $5)
         RETURNING id`,
        [otherTenantId, otherTenantRunId, otherRunAgent, otherAgent, otherTenantHeadSha],
      );
      otherFindingId = otherFinding.rows[0]?.id ?? '';
      await otherFindingClient.query(
        `INSERT INTO "${schema}".finding_evidence
           (tenant_id, finding_id, source, evidence_level, evidence_tier, summary)
         VALUES ($1, $2, 'test', 'test_reproduced', 1, 'A test reproduced it.')`,
        [otherTenantId, otherFindingId],
      );
      await otherFindingClient.query('COMMIT');
    } catch (error) {
      await otherFindingClient.query('ROLLBACK');
      throw error;
    } finally {
      otherFindingClient.release();
    }
    const otherAudit = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".audit_events
         (tenant_id, actor_type, actor_id, action, scope, resource_type, resource_id, head_sha)
       VALUES ($1, 'user', 'moderator', 'finding.override', 'finding', 'finding', $2, $3)
       RETURNING id`,
      [otherTenantId, otherFindingId, otherTenantHeadSha],
    );
    const otherAuditId = otherAudit.rows[0]?.id ?? '';

    await expect(
      pool.query(
        `INSERT INTO "${schema}".overrides
           (tenant_id, review_run_id, finding_id, actor_type, actor_id, reason, scope, head_sha,
            audit_event_id)
         VALUES ($1, $2, $3, 'user', 'moderator', 'Other tenant row', 'finding', $4, $5)`,
        [tenantId, otherTenantRunId, otherFindingId, otherTenantHeadSha, otherAuditId],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    // Correct-tenant run, finding and SHA with an audit event owned by the other
    // tenant must fail specifically on the audit composite FK.
    await expect(
      pool.query(
        `INSERT INTO "${schema}".overrides
           (tenant_id, review_run_id, finding_id, actor_type, actor_id, reason, scope, head_sha,
            audit_event_id)
         VALUES ($1, $2, $3, 'user', 'moderator', 'Cross tenant audit', 'finding', $4, $5)`,
        [tenantId, runId, findingId, headSha, otherAuditId],
      ),
    ).rejects.toMatchObject({
      code: '23503',
      constraint: 'overrides_audit_event_id_tenant_id_fkey',
    });
  }, 30000);

  it('persists finding lifecycle transitions atomically', async () => {
    const tenantId = await tenant('lifecycle-persistence-tenant');
    const otherTenantId = await tenant('lifecycle-other-tenant');
    const orgId = await organization(tenantId, 13001, 'lifecycle-persistence-tenant');
    const installationId = await installation(tenantId, orgId, 13002);
    const repositoryId = await repository(
      tenantId,
      orgId,
      installationId,
      13003,
      'lifecycle-persistence-tenant/repo',
    );
    const pullRequestId = await pullRequest(tenantId, repositoryId, 16);
    const headSha = '7'.repeat(40);
    const snapshotId = await commitSnapshot(tenantId, repositoryId, pullRequestId, headSha);
    const runId = await reviewRun(tenantId, repositoryId, pullRequestId, snapshotId, headSha);
    const agent = await agentManifest('lifecycle-persistence-agent');
    const configuration = await agentConfiguration(tenantId, repositoryId, agent, 1, 'deep');
    const runAgent = await reviewRunAgent(tenantId, runId, agent, configuration, 'review');

    const client = await pool.connect();
    let findingId!: string;
    try {
      await client.query('BEGIN');
      const finding = await client.query<{ id: string }>(
        `INSERT INTO "${schema}".findings
           (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
            title, body, severity, evidence_level, confidence, file_path, line, head_sha)
         VALUES ($1, $2, $3, $4, 'lifecycle-fingerprint', 'Lifecycle finding',
                 'Finding used for lifecycle persistence.', 'high',
                 'test_reproduced', 0.9, 'src/lifecycle.ts', 1, $5)
         RETURNING id`,
        [tenantId, runId, runAgent, agent, headSha],
      );
      findingId = finding.rows[0]?.id ?? '';
      await client.query(
        `INSERT INTO "${schema}".finding_evidence
           (tenant_id, finding_id, source, evidence_level, evidence_tier, summary)
         VALUES ($1, $2, 'test', 'test_reproduced', 1, 'A test reproduced it.')`,
        [tenantId, findingId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const initial = await pool.query<{ lifecycle_state: string }>(
      `SELECT lifecycle_state FROM "${schema}".findings WHERE id = $1`,
      [findingId],
    );
    expect(initial.rows[0]?.lifecycle_state).toBe('detected');

    const detectedEvent = await pool.query<{
      from_lifecycle_state: string | null;
      to_lifecycle_state: string;
      epoch: number;
    }>(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
          occurred_at)
       VALUES ($1, $2, 'detected', 'detected', 'agent', 'dataguard',
               '2026-11-03T13:00:00Z')
       RETURNING from_lifecycle_state, to_lifecycle_state, epoch`,
      [tenantId, findingId],
    );
    expect(detectedEvent.rows[0]).toEqual({
      from_lifecycle_state: null,
      to_lifecycle_state: 'detected',
      epoch: 1,
    });

    const verification = await pool.query<{
      from_lifecycle_state: string | null;
      to_lifecycle_state: string;
    }>(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
          reason, occurred_at)
       VALUES ($1, $2, 'verification_started', 'verification', 'agent', 'dataguard',
               'Verifying evidence.', '2026-11-03T13:01:00Z')
       RETURNING from_lifecycle_state, to_lifecycle_state`,
      [tenantId, findingId],
    );
    expect(verification.rows[0]).toEqual({
      from_lifecycle_state: 'detected',
      to_lifecycle_state: 'verification',
    });

    const current = await pool.query<{ lifecycle_state: string }>(
      `SELECT lifecycle_state FROM "${schema}".findings WHERE id = $1`,
      [findingId],
    );
    expect(current.rows[0]?.lifecycle_state).toBe('verification');

    // The transition is legal, but the event type does not match the target state.
    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            occurred_at)
         VALUES ($1, $2, 'confirmed', 'rejected', 'agent', 'verifier',
                 '2026-11-03T13:02:00Z')`,
        [tenantId, findingId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await pool.query(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
          occurred_at)
       VALUES ($1, $2, 'confirmed', 'confirmed', 'agent', 'verifier',
               '2026-11-03T13:02:00Z')`,
      [tenantId, findingId],
    );
    await pool.query(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
          occurred_at)
       VALUES ($1, $2, 'published', 'published', 'github_app', 'ctr-app',
               '2026-11-03T13:03:00Z')`,
      [tenantId, findingId],
    );
    await pool.query(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
          reason, occurred_at)
       VALUES ($1, $2, 'resolved', 'resolved', 'user', 'developer', 'Fixed.',
               '2026-11-03T13:04:00Z')`,
      [tenantId, findingId],
    );

    const resolved = await pool.query<{ lifecycle_state: string }>(
      `SELECT lifecycle_state FROM "${schema}".findings WHERE id = $1`,
      [findingId],
    );
    expect(resolved.rows[0]?.lifecycle_state).toBe('resolved');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            occurred_at)
         VALUES ($1, $2, 'verification_started', 'verification', 'agent', 'dataguard',
                 '2026-11-03T13:05:00Z')`,
        [tenantId, findingId],
      ),
    ).rejects.toThrow('illegal finding lifecycle transition resolved -> verification');

    const reopened = await pool.query<{
      from_lifecycle_state: string | null;
      to_lifecycle_state: string;
      epoch: number;
    }>(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
          reason, epoch, occurred_at)
       VALUES ($1, $2, 'detected', 'detected', 'user', 'developer', 'Reopened.',
               2, '2026-11-03T13:05:00Z')
       RETURNING from_lifecycle_state, to_lifecycle_state, epoch`,
      [tenantId, findingId],
    );
    expect(reopened.rows[0]).toEqual({
      from_lifecycle_state: null,
      to_lifecycle_state: 'detected',
      epoch: 2,
    });

    const reopenedState = await pool.query<{ lifecycle_state: string }>(
      `SELECT lifecycle_state FROM "${schema}".findings WHERE id = $1`,
      [findingId],
    );
    expect(reopenedState.rows[0]?.lifecycle_state).toBe('detected');

    await pool.query(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
          occurred_at, epoch)
       VALUES ($1, $2, 'verification_started', 'verification', 'agent', 'dataguard',
               '2026-11-03T13:06:00Z', 2)`,
      [tenantId, findingId],
    );

    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            occurred_at, epoch)
         VALUES ($1, $2, 'verification_started', 'verification', 'agent', 'dataguard',
                 '2026-11-03T13:07:00Z', 1)`,
        [tenantId, findingId],
      ),
    ).rejects.toThrow('does not match current epoch 2');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            occurred_at, epoch)
         VALUES ($1, $2, 'detected', 'detected', 'user', 'developer',
                 '2026-11-03T13:08:00Z', 3)`,
        [tenantId, findingId],
      ),
    ).rejects.toThrow('must open the next epoch');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            occurred_at, epoch)
         VALUES ($1, $2, 'detected', 'detected', 'user', 'developer',
                 '2026-11-03T13:08:00Z', 2)`,
        [tenantId, findingId],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    await pool.query(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
          reason, occurred_at, epoch)
       VALUES ($1, $2, 'rejected', 'rejected', 'agent', 'verifier', 'Not reproducible.',
               '2026-11-03T13:09:00Z', 2)`,
      [tenantId, findingId],
    );

    const reopenedAgain = await pool.query<{
      from_lifecycle_state: string | null;
      to_lifecycle_state: string;
      epoch: number;
    }>(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
          reason, occurred_at, epoch)
       VALUES ($1, $2, 'detected', 'detected', 'user', 'developer', 'Reopened again.',
               '2026-11-03T13:10:00Z', 3)
       RETURNING from_lifecycle_state, to_lifecycle_state, epoch`,
      [tenantId, findingId],
    );
    expect(reopenedAgain.rows[0]).toEqual({
      from_lifecycle_state: null,
      to_lifecycle_state: 'detected',
      epoch: 3,
    });

    const thirdEpochState = await pool.query<{ lifecycle_state: string }>(
      `SELECT lifecycle_state FROM "${schema}".findings WHERE id = $1`,
      [findingId],
    );
    expect(thirdEpochState.rows[0]?.lifecycle_state).toBe('detected');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id)
         VALUES ($1, $2, 'verification_started', 'verification', 'agent', 'dataguard')`,
        [otherTenantId, findingId],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    // Existing status-based resolution events keep working.
    const statusEvent = await pool.query<{ from_status: string; to_status: string }>(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, from_status, to_status, actor_type, actor_id)
       VALUES ($1, $2, 'opened', 'open', 'open', 'system', 'system')
       RETURNING from_status, to_status`,
      [tenantId, findingId],
    );
    expect(statusEvent.rows[0]).toEqual({ from_status: 'open', to_status: 'open' });

    // `resolved` is shared with the legacy status vocabulary and is intentionally
    // allowed without a lifecycle target.
    const resolvedStatusEvent = await pool.query<{
      from_status: string;
      to_status: string;
    }>(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, from_status, to_status, actor_type, actor_id)
       VALUES ($1, $2, 'resolved', 'open', 'resolved', 'system', 'system')
       RETURNING from_status, to_status`,
      [tenantId, findingId],
    );
    expect(resolvedStatusEvent.rows[0]).toEqual({
      from_status: 'open',
      to_status: 'resolved',
    });
  }, 15000);

  it('enforces lifecycle event, chronology and branch integrity', async () => {
    const tenantId = await tenant('lifecycle-integrity-tenant');
    const otherTenantId = await tenant('lifecycle-integrity-other');
    const orgId = await organization(tenantId, 14001, 'lifecycle-integrity-tenant');
    const installationId = await installation(tenantId, orgId, 14002);
    const repositoryId = await repository(
      tenantId,
      orgId,
      installationId,
      14003,
      'lifecycle-integrity-tenant/repo',
    );
    const pullRequestId = await pullRequest(tenantId, repositoryId, 17);
    const headSha = '8'.repeat(40);
    const snapshotId = await commitSnapshot(tenantId, repositoryId, pullRequestId, headSha);
    const runId = await reviewRun(tenantId, repositoryId, pullRequestId, snapshotId, headSha);
    const agent = await agentManifest('lifecycle-integrity-agent');
    const configuration = await agentConfiguration(tenantId, repositoryId, agent, 1, 'deep');
    const runAgent = await reviewRunAgent(tenantId, runId, agent, configuration, 'review');

    const createFinding = async (fingerprint: string): Promise<string> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const finding = await client.query<{ id: string }>(
          `INSERT INTO "${schema}".findings
             (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
              title, body, severity, evidence_level, confidence, file_path, line, head_sha)
           VALUES ($1, $2, $3, $4, $5, 'Lifecycle finding',
                   'Finding used for lifecycle integrity.', 'high',
                   'test_reproduced', 0.9, 'src/lifecycle.ts', 1, $6)
           RETURNING id`,
          [tenantId, runId, runAgent, agent, fingerprint, headSha],
        );
        const id = finding.rows[0]?.id ?? '';
        await client.query(
          `INSERT INTO "${schema}".finding_evidence
             (tenant_id, finding_id, source, evidence_level, evidence_tier, summary)
           VALUES ($1, $2, 'test', 'test_reproduced', 1, 'A test reproduced it.')`,
          [tenantId, id],
        );
        await client.query('COMMIT');
        return id;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };

    const findingId = await createFinding('lifecycle-integrity-main');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            occurred_at)
         VALUES ($1, $2, 'verification_started', 'verification', 'agent', 'dataguard',
                 '2026-11-03T13:00:00Z')`,
        [tenantId, findingId],
      ),
    ).rejects.toThrow('has no detected event');

    await pool.query(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
          occurred_at)
       VALUES ($1, $2, 'detected', 'detected', 'agent', 'dataguard',
               '2026-11-03T13:00:00Z')`,
      [tenantId, findingId],
    );

    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            occurred_at)
         VALUES ($1, $2, 'detected', 'detected', 'agent', 'dataguard',
                 '2026-11-03T13:00:00Z')`,
        [tenantId, findingId],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            occurred_at)
         VALUES ($1, $2, 'verification_started', 'verification', 'agent', 'dataguard',
                 '2026-11-03T12:59:00Z')`,
        [tenantId, findingId],
      ),
    ).rejects.toThrow('before the previous event');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, from_lifecycle_state, to_lifecycle_state,
            actor_type, actor_id, occurred_at)
         VALUES ($1, $2, 'verification_started', 'verification', 'verification', 'agent',
                 'dataguard', '2026-11-03T13:00:30Z')`,
        [tenantId, findingId],
      ),
    ).rejects.toThrow('does not match current state');

    await pool.query(
      `INSERT INTO "${schema}".resolution_events
         (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
          occurred_at)
       VALUES ($1, $2, 'verification_started', 'verification', 'agent', 'dataguard',
               '2026-11-03T13:01:00Z')`,
      [tenantId, findingId],
    );

    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, from_status, to_status, from_lifecycle_state,
            actor_type, actor_id)
         VALUES ($1, $2, 'opened', 'open', 'open', 'detected', 'system', 'system')`,
        [tenantId, findingId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, from_status, to_status, actor_type, actor_id)
         VALUES ($1, $2, 'published', 'open', 'open', 'system', 'system')`,
        [tenantId, findingId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    const rejectedId = await createFinding('lifecycle-integrity-rejected');
    const rejectedEvents = [
      ['detected', 'detected', null, '14:00'],
      ['verification_started', 'verification', null, '14:01'],
      ['rejected', 'rejected', null, '14:02'],
      ['resolved', 'resolved', null, '14:03'],
    ] as const;
    for (const [eventType, toState, fromState, time] of rejectedEvents) {
      await pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, from_lifecycle_state, to_lifecycle_state,
            actor_type, actor_id, occurred_at)
         VALUES ($1, $2, $3, $4, $5, 'agent', 'dataguard', $6)`,
        [tenantId, rejectedId, eventType, fromState, toState, `2026-11-03T${time}:00Z`],
      );
    }
    const rejectedState = await pool.query<{ lifecycle_state: string }>(
      `SELECT lifecycle_state FROM "${schema}".findings WHERE id = $1`,
      [rejectedId],
    );
    expect(rejectedState.rows[0]?.lifecycle_state).toBe('resolved');

    const disputedId = await createFinding('lifecycle-integrity-disputed');
    const disputedEvents = [
      ['detected', 'detected', '15:00'],
      ['verification_started', 'verification', '15:01'],
      ['disputed', 'disputed', '15:02'],
      ['resolved', 'resolved', '15:03'],
    ] as const;
    for (const [eventType, toState, time] of disputedEvents) {
      await pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            occurred_at)
         VALUES ($1, $2, $3, $4, 'agent', 'dataguard', $5)`,
        [tenantId, disputedId, eventType, toState, `2026-11-03T${time}:00Z`],
      );
    }
    const disputedState = await pool.query<{ lifecycle_state: string }>(
      `SELECT lifecycle_state FROM "${schema}".findings WHERE id = $1`,
      [disputedId],
    );
    expect(disputedState.rows[0]?.lifecycle_state).toBe('resolved');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            occurred_at)
         VALUES ($1, $2, 'verification_started', 'verification', 'agent', 'dataguard',
                 '2026-11-03T13:05:00Z')`,
        [otherTenantId, findingId],
      ),
    ).rejects.toThrow(/does not exist for tenant/);
  }, 20000);

  it('backfills a detected event for findings created before the lifecycle migration', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-lifecycle-backfill-'));
    const schemaCopy = `test_${Math.random().toString(36).slice(2, 10)}`;
    const migrations = discoverMigrations(migrationsDirectory);
    const beforeLifecycle = migrations.filter((migration) => migration.name < '0013');
    const lifecycle = migrations.find((migration) => migration.name.startsWith('0013'));
    if (lifecycle === undefined) {
      throw new Error('expected migration 0013');
    }

    let findingId!: string;
    let findingCreatedAt!: Date | null;
    try {
      await pool.query(`CREATE SCHEMA "${schemaCopy}"`);
      for (const migration of beforeLifecycle) {
        writeFileSync(join(directory, migration.name), migration.sql, 'utf8');
      }
      const before = await runMigrations(pool, { directory, schema: schemaCopy });
      expect(before.applied).toEqual(
        beforeLifecycle.map((migration) => migration.name.slice(0, 4)),
      );

      const client = await pool.connect();
      const headSha = '9'.repeat(40);
      try {
        await client.query('BEGIN');
        const tenant = await client.query<{ id: string }>(
          `INSERT INTO "${schemaCopy}".tenants (slug, name)
           VALUES ('legacy-backfill', 'legacy-backfill') RETURNING id`,
        );
        const tenantId = tenant.rows[0]?.id ?? '';
        const organization = await client.query<{ id: string }>(
          `INSERT INTO "${schemaCopy}".organizations (tenant_id, github_org_id, login)
           VALUES ($1, 15001, 'legacy-backfill') RETURNING id`,
          [tenantId],
        );
        const organizationId = organization.rows[0]?.id ?? '';
        const installation = await client.query<{ id: string }>(
          `INSERT INTO "${schemaCopy}".installations
             (tenant_id, organization_id, github_installation_id, app_slug)
           VALUES ($1, $2, 15002, 'completetech-review') RETURNING id`,
          [tenantId, organizationId],
        );
        const installationId = installation.rows[0]?.id ?? '';
        const repository = await client.query<{ id: string }>(
          `INSERT INTO "${schemaCopy}".repositories
             (tenant_id, organization_id, installation_id, github_repo_id, full_name)
           VALUES ($1, $2, $3, 15003, 'legacy-backfill/repo') RETURNING id`,
          [tenantId, organizationId, installationId],
        );
        const repositoryId = repository.rows[0]?.id ?? '';
        const pullRequest = await client.query<{ id: string }>(
          `INSERT INTO "${schemaCopy}".pull_requests
             (tenant_id, repository_id, github_pr_number, title, author_login, base_ref,
              head_ref, state)
           VALUES ($1, $2, 18, 'Legacy', 'author', 'main', 'feature', 'open') RETURNING id`,
          [tenantId, repositoryId],
        );
        const pullRequestId = pullRequest.rows[0]?.id ?? '';
        const snapshot = await client.query<{ id: string }>(
          `INSERT INTO "${schemaCopy}".commit_snapshots
             (tenant_id, repository_id, pull_request_id, head_sha, base_sha, files)
           VALUES ($1, $2, $3, $4, $5, '[]'::jsonb) RETURNING id`,
          [tenantId, repositoryId, pullRequestId, headSha, 'a'.repeat(40)],
        );
        const snapshotId = snapshot.rows[0]?.id ?? '';
        const run = await client.query<{ id: string }>(
          `INSERT INTO "${schemaCopy}".review_runs
             (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [tenantId, repositoryId, pullRequestId, snapshotId, headSha],
        );
        const runId = run.rows[0]?.id ?? '';
        const manifest = await client.query<{ id: string }>(
          `INSERT INTO "${schemaCopy}".agent_manifests
             (key, version, name, document, checksum, created_by)
           VALUES ('legacy-backfill-agent', '1.0.0', 'legacy-backfill-agent', '{}'::jsonb,
                   $1, 'owner') RETURNING id`,
          ['b'.repeat(64)],
        );
        const manifestId = manifest.rows[0]?.id ?? '';
        const configuration = await client.query<{ id: string }>(
          `INSERT INTO "${schemaCopy}".agent_configurations
             (tenant_id, repository_id, agent_manifest_id, version, model_alias)
           VALUES ($1, $2, $3, 1, 'deep') RETURNING id`,
          [tenantId, repositoryId, manifestId],
        );
        const configurationId = configuration.rows[0]?.id ?? '';
        const runAgent = await client.query<{ id: string }>(
          `INSERT INTO "${schemaCopy}".review_run_agents
             (tenant_id, review_run_id, agent_manifest_id, configuration_id, stage, status)
           VALUES ($1, $2, $3, $4, 'review', 'completed') RETURNING id`,
          [tenantId, runId, manifestId, configurationId],
        );
        const runAgentId = runAgent.rows[0]?.id ?? '';
        const finding = await client.query<{ id: string; created_at: Date }>(
          `INSERT INTO "${schemaCopy}".findings
             (tenant_id, review_run_id, review_run_agent_id, agent_manifest_id, fingerprint,
              title, body, severity, evidence_level, confidence, file_path, line, head_sha)
           VALUES ($1, $2, $3, $4, 'legacy-backfill-fingerprint', 'Legacy finding',
                   'Backfill test.', 'high', 'test_reproduced', 0.9, 'src/legacy.ts', 1, $5)
           RETURNING id, created_at`,
          [tenantId, runId, runAgentId, manifestId, headSha],
        );
        findingId = finding.rows[0]?.id ?? '';
        findingCreatedAt = finding.rows[0]?.created_at ?? null;
        await client.query(
          `INSERT INTO "${schemaCopy}".finding_evidence
             (tenant_id, finding_id, source, evidence_level, evidence_tier, summary)
           VALUES ($1, $2, 'test', 'test_reproduced', 1, 'Legacy evidence.')`,
          [tenantId, findingId],
        );
        await client.query(
          `INSERT INTO "${schemaCopy}".resolution_events
             (tenant_id, finding_id, event_type, from_status, to_status, actor_type, actor_id)
           VALUES ($1, $2, 'opened', 'open', 'open', 'system', 'legacy')`,
          [tenantId, findingId],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }

      writeFileSync(join(directory, lifecycle.name), lifecycle.sql, 'utf8');
      const after = await runMigrations(pool, { directory, schema: schemaCopy });
      expect(after.applied).toEqual(['0013']);

      const detected = await pool.query<{
        occurred_at: Date;
        actor_id: string;
        details: { backfilled: boolean };
      }>(
        `SELECT occurred_at, actor_id, details
         FROM "${schemaCopy}".resolution_events
         WHERE finding_id = $1 AND to_lifecycle_state = 'detected'`,
        [findingId],
      );
      expect(detected.rows).toHaveLength(1);
      expect(detected.rows[0]?.actor_id).toBe('migration-0013');
      expect(detected.rows[0]?.details).toEqual({ backfilled: true });
      expect(findingCreatedAt).not.toBeNull();
      expect(new Date(detected.rows[0]!.occurred_at).getTime()).toBe(findingCreatedAt!.getTime());

      const tenantRow = await pool.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM "${schemaCopy}".findings WHERE id = $1`,
        [findingId],
      );
      const tenantId = tenantRow.rows[0]?.tenant_id ?? '';

      await pool.query(
        `INSERT INTO "${schemaCopy}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            occurred_at)
         VALUES ($1, $2, 'verification_started', 'verification', 'agent', 'dataguard',
                 now())`,
        [tenantId, findingId],
      );
      await pool.query(
        `INSERT INTO "${schemaCopy}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            occurred_at)
         VALUES ($1, $2, 'confirmed', 'confirmed', 'agent', 'policy', now())`,
        [tenantId, findingId],
      );
      await pool.query(
        `INSERT INTO "${schemaCopy}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            reason, occurred_at)
         VALUES ($1, $2, 'resolved', 'resolved', 'user', 'developer', 'Fixed.', now())`,
        [tenantId, findingId],
      );

      const epochs = migrations.find((migration) => migration.name.startsWith('0014'));
      if (epochs === undefined) {
        throw new Error('expected migration 0014');
      }
      writeFileSync(join(directory, epochs.name), epochs.sql, 'utf8');
      const afterEpochs = await runMigrations(pool, { directory, schema: schemaCopy });
      expect(afterEpochs.applied).toEqual(['0014']);

      const upgraded = await pool.query<{ epoch: number }>(
        `SELECT epoch FROM "${schemaCopy}".resolution_events
         WHERE finding_id = $1 AND to_lifecycle_state = 'detected'`,
        [findingId],
      );
      expect(upgraded.rows).toHaveLength(1);
      expect(upgraded.rows[0]?.epoch).toBe(1);

      const reopened = await pool.query<{
        from_lifecycle_state: string | null;
        to_lifecycle_state: string;
        epoch: number;
      }>(
        `INSERT INTO "${schemaCopy}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            epoch, occurred_at)
         VALUES ($1, $2, 'detected', 'detected', 'user', 'developer', 2, now())
         RETURNING from_lifecycle_state, to_lifecycle_state, epoch`,
        [tenantId, findingId],
      );
      expect(reopened.rows[0]).toEqual({
        from_lifecycle_state: null,
        to_lifecycle_state: 'detected',
        epoch: 2,
      });

      await expect(
        pool.query(
          `INSERT INTO "${schemaCopy}".resolution_events
             (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
              epoch, occurred_at)
           VALUES ($1, $2, 'detected', 'detected', 'user', 'developer', 2, now())`,
          [tenantId, findingId],
        ),
      ).rejects.toMatchObject({ code: '23505' });

      await expect(
        pool.query(
          `INSERT INTO "${schemaCopy}".resolution_events
             (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
              epoch, occurred_at)
           VALUES ($1, $2, 'verification_started', 'verification', 'agent', 'dataguard',
                   1, now())`,
          [tenantId, findingId],
        ),
      ).rejects.toThrow('does not match current epoch 2');

      const lifecycleRows = await pool.query<{
        finding_id: string;
        event_type: string;
        from_lifecycle_state: string | null;
        to_lifecycle_state: string;
        actor_type: string;
        actor_id: string;
        reason: string | null;
        occurred_at: Date;
        epoch: number;
      }>(
        `SELECT finding_id, event_type, from_lifecycle_state, to_lifecycle_state,
                actor_type, actor_id, reason, occurred_at, epoch
           FROM "${schemaCopy}".resolution_events
          WHERE tenant_id = $1 AND finding_id = $2 AND to_lifecycle_state IS NOT NULL
          ORDER BY epoch, occurred_at`,
        [tenantId, findingId],
      );
      const reconstructed = reconstructFindingLifecycle(findingId, lifecycleRows.rows);
      expect(reconstructed.state).toBe('detected');
      expect(reconstructed.epoch).toBe(2);
      expect(reconstructed.events.map((event) => event.epoch)).toEqual([1, 1, 1, 1, 2]);
      expect(reconstructed.events.map((event) => event.toState)).toEqual([
        'detected',
        'verification',
        'confirmed',
        'resolved',
        'detected',
      ]);

      const lifecycleState = await pool.query<{ lifecycle_state: string }>(
        `SELECT lifecycle_state FROM "${schemaCopy}".findings WHERE id = $1`,
        [findingId],
      );
      expect(lifecycleState.rows[0]?.lifecycle_state).toBe('detected');

      // Two epoch-2 events sharing one literal timestamp: the query cannot order the
      // tie, so reconstruction must chain-order by fromState/toState regardless of the
      // returned row order. Parsed through PersistedLifecycleRowSchema to prove the pg
      // row shape (Date timestamptz, integer epoch) reconstructs end to end.
      const tiedAt = '2030-01-01T00:00:00+00:00';
      await pool.query(
        `INSERT INTO "${schemaCopy}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            epoch, occurred_at)
         VALUES ($1, $2, 'verification_started', 'verification', 'agent', 'dataguard',
                 2, $3)`,
        [tenantId, findingId, tiedAt],
      );
      await pool.query(
        `INSERT INTO "${schemaCopy}".resolution_events
           (tenant_id, finding_id, event_type, to_lifecycle_state, actor_type, actor_id,
            epoch, occurred_at)
         VALUES ($1, $2, 'confirmed', 'confirmed', 'agent', 'policy', 2, $3)`,
        [tenantId, findingId, tiedAt],
      );

      const tiedRows = await pool.query(
        `SELECT finding_id, event_type, from_lifecycle_state, to_lifecycle_state,
                actor_type, actor_id, reason, occurred_at, epoch
           FROM "${schemaCopy}".resolution_events
          WHERE tenant_id = $1 AND finding_id = $2 AND to_lifecycle_state IS NOT NULL
          ORDER BY epoch, occurred_at`,
        [tenantId, findingId],
      );
      expect(tiedRows.rows).toHaveLength(7);
      const tiedForward = reconstructFindingLifecycle(
        findingId,
        tiedRows.rows.map((row) => PersistedLifecycleRowSchema.parse(row)),
      );
      const tiedReversed = reconstructFindingLifecycle(
        findingId,
        [...tiedRows.rows].reverse().map((row) => PersistedLifecycleRowSchema.parse(row)),
      );
      const tiedStates = [
        'detected',
        'verification',
        'confirmed',
        'resolved',
        'detected',
        'verification',
        'confirmed',
      ];
      expect(tiedForward.state).toBe('confirmed');
      expect(tiedForward.epoch).toBe(2);
      expect(tiedForward.events.map((event) => event.toState)).toEqual(tiedStates);
      expect(tiedReversed.state).toBe('confirmed');
      expect(tiedReversed.epoch).toBe(2);
      expect(tiedReversed.events.map((event) => event.toState)).toEqual(tiedStates);

      const legacy = await pool.query<{ count: string }>(
        `SELECT count(*) FROM "${schemaCopy}".resolution_events
         WHERE finding_id = $1 AND event_type = 'opened'`,
        [findingId],
      );
      expect(legacy.rows[0]?.count).toBe('1');
    } finally {
      await pool.query(`DROP SCHEMA IF EXISTS "${schemaCopy}" CASCADE`);
      rmSync(directory, { recursive: true, force: true });
    }
  }, 20000);

  it('rejects a missing target schema without falling back to public', async () => {
    const before = await pool.query<{ count: string }>(
      `SELECT count(*) FROM pg_tables WHERE schemaname = 'public'`,
    );
    const missing = `missing_${Math.random().toString(36).slice(2, 10)}`;
    await expect(
      runMigrations(pool, { directory: migrationsDirectory, schema: missing }),
    ).rejects.toThrow('does not exist');
    const after = await pool.query<{ count: string }>(
      `SELECT count(*) FROM pg_tables WHERE schemaname = 'public'`,
    );
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
  });

  it('applies nothing on a second run', async () => {
    const result = await runMigrations(pool, { directory: migrationsDirectory, schema });
    expect(result.applied).toEqual([]);
  });

  it('rejects a migration that changes after it was applied', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-migrations-'));
    const schemaCopy = `test_${Math.random().toString(36).slice(2, 10)}`;
    const source = discoverMigrations(migrationsDirectory)[0];
    if (source === undefined) {
      throw new Error('expected a migration fixture');
    }
    writeFileSync(join(directory, source.name), source.sql, 'utf8');

    try {
      await pool.query(`CREATE SCHEMA "${schemaCopy}"`);
      await runMigrations(pool, { directory, schema: schemaCopy });
      writeFileSync(join(directory, source.name), `${source.sql}\n-- edited`, 'utf8');

      await expect(runMigrations(pool, { directory, schema: schemaCopy })).rejects.toThrow(
        MigrationError,
      );
      await expect(runMigrations(pool, { directory, schema: schemaCopy })).rejects.toThrow(
        'changed after it was applied',
      );
    } finally {
      await pool.query(`DROP SCHEMA IF EXISTS "${schemaCopy}" CASCADE`);
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
