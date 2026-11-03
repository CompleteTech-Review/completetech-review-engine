import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
           (tenant_id, billing_account_id, channel, authoritative)
         VALUES ($1, $2, $3, true)`,
        [tenantId, accountId, channel],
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

  async function ledgerAccount(tenantId: string, units: number, micros: number): Promise<string> {
    const account = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".usage_ledger_accounts
         (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units, safety_reserve_micros)
       VALUES ($1, $2, $3, 0, 0) RETURNING id`,
      [tenantId, units, micros],
    );
    return account.rows[0]?.id ?? '';
  }

  async function openReservation(
    tenantId: string,
    accountId: string,
    key: string,
    units: number,
    micros: number,
  ): Promise<string> {
    const reservation = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".usage_reservations
         (tenant_id, account_id, idempotency_key, requested_units, requested_cost_micros)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenantId, accountId, key, units, micros],
    );
    return reservation.rows[0]?.id ?? '';
  }

  async function usageEvent(
    tenantId: string,
    reservationId: string,
    key: string,
    units: number,
    micros: number,
  ): Promise<void> {
    await pool.query(
      `INSERT INTO "${schema}".usage_events
         (tenant_id, reservation_id, kind, units, cost_micros, idempotency_key)
       VALUES ($1, $2, 'model', $3, $4, $5)`,
      [tenantId, reservationId, units, micros, key],
    );
  }

  async function settleReservation(tenantId: string, reservationId: string): Promise<void> {
    await pool.query(
      `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id, currency)
       VALUES ($1, $2, 'USD')`,
      [tenantId, reservationId],
    );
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
        'installations',
        'members',
        'roles',
        'member_roles',
        'webhook_deliveries',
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
        'agent_configurations',
        'fusion_groups',
        'fusion_group_members',
        'review_run_agents',
        'payment_provider_events',
        'reconciliation_records',
        'audit_events',
        'usage_ledger_accounts',
        'usage_reservations',
        'usage_events',
        'usage_settlements',
        'model_invocations',
      ]),
    );

    for (const table of names.filter(
      (name) => !['tenants', 'schema_migrations', 'plans', 'agent_manifests'].includes(name),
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
         (tenant_id, delivery_id, status) VALUES ($1, 'delivery-1', 'reconciled')`,
      [tenantId],
    );
    await expect(
      pool.query(
        `INSERT INTO "${schema}".delivery_reconciliations
           (tenant_id, delivery_id, status) VALUES ($1, 'delivery-missing', 'missing')`,
        [tenantId],
      ),
    ).rejects.toMatchObject({ code: '23503' });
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
           (tenant_id, billing_account_id, channel, authoritative)
         VALUES ($1, $2, 'stripe', true)`,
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
           (tenant_id, billing_account_id, channel, authoritative)
         VALUES ($1, $2, 'stripe', true)`,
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
      'append-only',
    );

    const count = await pool.query<{ count: string }>(
      `SELECT count(*) FROM "${schema}".audit_events`,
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
      overage_units: string;
      overage_cost_micros: string;
      released_units: string;
      released_cost_micros: string;
    }>(
      `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id, currency)
       VALUES ($1, $2, 'USD')
       RETURNING settled_units, settled_cost_micros, overage_units, overage_cost_micros,
                 released_units, released_cost_micros`,
      [tenantId, reservationId],
    );
    expect(settlement.rows[0]).toEqual({
      settled_units: '15.0000',
      settled_cost_micros: '1500',
      overage_units: '0.0000',
      overage_cost_micros: '0',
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
        `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id) VALUES ($1, $2)`,
        [tenantId, reservationId],
      ),
    ).rejects.toThrow('not open for settlement');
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

  it('rejects changing the id of a reservation', async () => {
    const tenantId = await tenant('ledger-freeze-id-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'freeze-id', 10, 1000);

    await expect(
      pool.query(`UPDATE "${schema}".usage_reservations SET id = gen_random_uuid() WHERE id = $1`, [
        reservationId,
      ]),
    ).rejects.toThrow('identity and terms are frozen');
  });

  it('rejects moving a reservation to another tenant', async () => {
    const tenantId = await tenant('ledger-freeze-tenant-a');
    const otherTenantId = await tenant('ledger-freeze-tenant-b');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'freeze-tenant', 10, 1000);

    await expect(
      pool.query(`UPDATE "${schema}".usage_reservations SET tenant_id = $2 WHERE id = $1`, [
        reservationId,
        otherTenantId,
      ]),
    ).rejects.toThrow('identity and terms are frozen');
  });

  it('rejects re-pointing a reservation at another ledger account', async () => {
    const tenantId = await tenant('ledger-freeze-account-tenant');
    const otherTenantId = await tenant('ledger-freeze-account-other');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const otherAccountId = await ledgerAccount(otherTenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'freeze-account', 10, 1000);

    await expect(
      pool.query(`UPDATE "${schema}".usage_reservations SET account_id = $2 WHERE id = $1`, [
        reservationId,
        otherAccountId,
      ]),
    ).rejects.toThrow('identity and terms are frozen');
  });

  it('rejects changing the idempotency key of a reservation', async () => {
    const tenantId = await tenant('ledger-freeze-key-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'freeze-key', 10, 1000);

    await expect(
      pool.query(
        `UPDATE "${schema}".usage_reservations SET idempotency_key = 'rotated' WHERE id = $1`,
        [reservationId],
      ),
    ).rejects.toThrow('identity and terms are frozen');
  });

  it('rejects changing the requested amounts of a reservation', async () => {
    const tenantId = await tenant('ledger-freeze-requested-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'freeze-requested', 10, 1000);

    await expect(
      pool.query(
        `UPDATE "${schema}".usage_reservations
            SET requested_units = requested_units + 1, requested_cost_micros = 2000
          WHERE id = $1`,
        [reservationId],
      ),
    ).rejects.toThrow('identity and terms are frozen');
  });

  it('rejects changing the reserved amounts of a reservation', async () => {
    const tenantId = await tenant('ledger-freeze-reserved-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'freeze-reserved', 10, 1000);

    await expect(
      pool.query(
        `UPDATE "${schema}".usage_reservations
            SET reserved_units = reserved_units + 1, reserved_cost_micros = 2000
          WHERE id = $1`,
        [reservationId],
      ),
    ).rejects.toThrow('identity and terms are frozen');
  });

  it('freezes the review run of a reservation', async () => {
    const tenantId = await tenant('ledger-freeze-run-tenant');
    const orgId = await organization(tenantId, 12001, 'freeze-run-org');
    const installationId = await installation(tenantId, orgId, 12002);
    const repositoryId = await repository(
      tenantId,
      orgId,
      installationId,
      12003,
      'freeze-run/repo',
    );
    const pullRequestId = await pullRequest(tenantId, repositoryId, 21);
    const headSha = '2'.repeat(40);
    const snapshotId = await commitSnapshot(tenantId, repositoryId, pullRequestId, headSha);
    const runId = await reviewRun(tenantId, repositoryId, pullRequestId, snapshotId, headSha);
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".usage_reservations
         (tenant_id, account_id, review_run_id, idempotency_key, requested_units, requested_cost_micros)
       VALUES ($1, $2, $3, 'freeze-run', 10, 1000) RETURNING id`,
      [tenantId, accountId, runId],
    );
    const reservationId = inserted.rows[0]?.id ?? '';

    await expect(
      pool.query(`UPDATE "${schema}".usage_reservations SET review_run_id = NULL WHERE id = $1`, [
        reservationId,
      ]),
    ).rejects.toThrow('identity and terms are frozen');
  });

  it('rejects reopening a settled reservation to settle it twice', async () => {
    const tenantId = await tenant('ledger-double-settle-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'double-settle', 10, 1000);
    await usageEvent(tenantId, reservationId, 'double-settle-e1', 4, 400);
    await settleReservation(tenantId, reservationId);

    await expect(
      pool.query(
        `UPDATE "${schema}".usage_reservations
            SET status = 'reserved', closed_at = NULL
          WHERE id = $1`,
        [reservationId],
      ),
    ).rejects.toThrow('illegal usage reservation status transition settled -> reserved');

    await expect(
      pool.query(
        `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id, currency)
         VALUES ($1, $2, 'USD')`,
        [tenantId, reservationId],
      ),
    ).rejects.toThrow('not open for settlement');
  });

  it('rejects a same-state rewrite of an open reservation', async () => {
    const tenantId = await tenant('ledger-rewrite-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'rewrite', 10, 1000);

    await expect(
      pool.query(`UPDATE "${schema}".usage_reservations SET status = 'reserved' WHERE id = $1`, [
        reservationId,
      ]),
    ).rejects.toThrow('illegal usage reservation status transition reserved -> reserved');
  });

  it('rejects moving a settled reservation to released', async () => {
    const tenantId = await tenant('ledger-settled-released-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'settled-released', 10, 1000);
    await settleReservation(tenantId, reservationId);

    await expect(
      pool.query(`UPDATE "${schema}".usage_reservations SET status = 'released' WHERE id = $1`, [
        reservationId,
      ]),
    ).rejects.toThrow('illegal usage reservation status transition settled -> released');
  });

  it('rejects reopening an expired reservation', async () => {
    const tenantId = await tenant('ledger-expired-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'expired', 10, 1000);
    await pool.query(
      `UPDATE "${schema}".usage_reservations
          SET status = 'expired', closed_at = now()
        WHERE id = $1`,
      [reservationId],
    );

    await expect(
      pool.query(
        `UPDATE "${schema}".usage_reservations
            SET status = 'reserved', closed_at = NULL
          WHERE id = $1`,
        [reservationId],
      ),
    ).rejects.toThrow('illegal usage reservation status transition expired -> reserved');
  });

  it('rejects closing a reservation without closed_at', async () => {
    const tenantId = await tenant('ledger-closed-at-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'closed-at', 10, 1000);

    await expect(
      pool.query(`UPDATE "${schema}".usage_reservations SET status = 'settled' WHERE id = $1`, [
        reservationId,
      ]),
    ).rejects.toThrow('cannot close without closed_at');
  });

  it('closes a reservation as settled with closed_at', async () => {
    const tenantId = await tenant('ledger-close-settled-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'close-settled', 10, 1000);
    await usageEvent(tenantId, reservationId, 'close-settled-e1', 2, 200);

    const closed = await pool.query<{ status: string; closed_at: Date | null }>(
      `UPDATE "${schema}".usage_reservations
          SET status = 'settled', closed_at = now()
        WHERE id = $1
        RETURNING status, closed_at`,
      [reservationId],
    );
    expect(closed.rows[0]?.status).toBe('settled');
    expect(closed.rows[0]?.closed_at).not.toBeNull();

    await expect(usageEvent(tenantId, reservationId, 'close-settled-late', 1, 100)).rejects.toThrow(
      'is not open',
    );
  });

  it('closes a reservation as released with closed_at', async () => {
    const tenantId = await tenant('ledger-close-released-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'close-released', 10, 1000);

    const closed = await pool.query<{ status: string; closed_at: Date | null }>(
      `UPDATE "${schema}".usage_reservations
          SET status = 'released', closed_at = now()
        WHERE id = $1
        RETURNING status, closed_at`,
      [reservationId],
    );
    expect(closed.rows[0]?.status).toBe('released');
    expect(closed.rows[0]?.closed_at).not.toBeNull();
  });

  it('closes a reservation as expired with closed_at', async () => {
    const tenantId = await tenant('ledger-close-expired-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'close-expired', 10, 1000);

    const closed = await pool.query<{ status: string; closed_at: Date | null }>(
      `UPDATE "${schema}".usage_reservations
          SET status = 'expired', closed_at = now()
        WHERE id = $1
        RETURNING status, closed_at`,
      [reservationId],
    );
    expect(closed.rows[0]?.status).toBe('expired');
    expect(closed.rows[0]?.closed_at).not.toBeNull();
  });

  it('rejects updating a usage event', async () => {
    const tenantId = await tenant('ledger-event-update-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'event-update', 10, 1000);
    await usageEvent(tenantId, reservationId, 'event-update-e1', 2, 200);

    await expect(
      pool.query(`UPDATE "${schema}".usage_events SET units = units + 1`),
    ).rejects.toThrow('append-only');
    const count = await pool.query<{ count: string }>(
      `SELECT count(*) FROM "${schema}".usage_events WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(count.rows[0]?.count).toBe('1');
  });

  it('rejects deleting a usage event', async () => {
    const tenantId = await tenant('ledger-event-delete-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'event-delete', 10, 1000);
    await usageEvent(tenantId, reservationId, 'event-delete-e1', 2, 200);

    await expect(pool.query(`DELETE FROM "${schema}".usage_events`)).rejects.toThrow('append-only');
  });

  it('rejects truncating usage events', async () => {
    await expect(pool.query(`TRUNCATE TABLE "${schema}".usage_events`)).rejects.toThrow(
      'append-only',
    );
  });

  it('rejects updating a settlement', async () => {
    const tenantId = await tenant('ledger-settlement-update-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'settlement-update', 10, 1000);
    await settleReservation(tenantId, reservationId);

    await expect(
      pool.query(`UPDATE "${schema}".usage_settlements SET settled_units = 0`),
    ).rejects.toThrow('append-only');
  });

  it('rejects deleting a settlement', async () => {
    const tenantId = await tenant('ledger-settlement-delete-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'settlement-delete', 10, 1000);
    await settleReservation(tenantId, reservationId);

    await expect(pool.query(`DELETE FROM "${schema}".usage_settlements`)).rejects.toThrow(
      'append-only',
    );
  });

  it('rejects truncating settlements', async () => {
    await expect(pool.query(`TRUNCATE TABLE "${schema}".usage_settlements`)).rejects.toThrow(
      'append-only',
    );
  });

  it('settles at the reservation cap and records overage instead of failing', async () => {
    const tenantId = await tenant('ledger-overage-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'overage', 10, 1000);

    // Simulate usage that bypassed the admission cap (a disabled trigger, a
    // bug, or manual drift): two 8-unit events against a 10-unit reservation.
    await pool.query(
      `ALTER TABLE "${schema}".usage_events DISABLE TRIGGER usage_events_require_open_reservation`,
    );
    try {
      await usageEvent(tenantId, reservationId, 'overage-e1', 8, 800);
      await usageEvent(tenantId, reservationId, 'overage-e2', 8, 800);
    } finally {
      await pool.query(
        `ALTER TABLE "${schema}".usage_events ENABLE TRIGGER usage_events_require_open_reservation`,
      );
    }

    const settlement = await pool.query<{
      settled_units: string;
      settled_cost_micros: string;
      overage_units: string;
      overage_cost_micros: string;
      released_units: string;
      released_cost_micros: string;
    }>(
      `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id, currency)
       VALUES ($1, $2, 'USD')
       RETURNING settled_units, settled_cost_micros, overage_units, overage_cost_micros,
                 released_units, released_cost_micros`,
      [tenantId, reservationId],
    );
    expect(settlement.rows[0]).toEqual({
      settled_units: '10.0000',
      settled_cost_micros: '1000',
      overage_units: '6.0000',
      overage_cost_micros: '600',
      released_units: '0.0000',
      released_cost_micros: '0',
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
      review_unit_balance: '90.0000',
      monetary_balance_micros: '99000',
    });

    const status = await pool.query<{ status: string }>(
      `SELECT status FROM "${schema}".usage_reservations WHERE id = $1`,
      [reservationId],
    );
    expect(status.rows[0]?.status).toBe('settled');
  });

  it('settles a reservation consumed exactly to its cap', async () => {
    const tenantId = await tenant('ledger-exact-cap-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'exact-cap', 10, 1000);
    await usageEvent(tenantId, reservationId, 'exact-cap-e1', 6, 600);
    await usageEvent(tenantId, reservationId, 'exact-cap-e2', 4, 400);

    const settlement = await pool.query<{
      settled_units: string;
      settled_cost_micros: string;
      overage_units: string;
      overage_cost_micros: string;
      released_units: string;
      released_cost_micros: string;
    }>(
      `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id, currency)
       VALUES ($1, $2, 'USD')
       RETURNING settled_units, settled_cost_micros, overage_units, overage_cost_micros,
                 released_units, released_cost_micros`,
      [tenantId, reservationId],
    );
    expect(settlement.rows[0]).toEqual({
      settled_units: '10.0000',
      settled_cost_micros: '1000',
      overage_units: '0.0000',
      overage_cost_micros: '0',
      released_units: '0.0000',
      released_cost_micros: '0',
    });
  });

  it('locks the reservation row in the usage-event admission trigger', async () => {
    const triggerDef = await pool.query<{ pg_get_triggerdef: string }>(
      `SELECT pg_get_triggerdef(oid) FROM pg_trigger
        WHERE tgrelid = '${schema}.usage_events'::regclass
          AND tgname = 'usage_events_require_open_reservation'`,
    );
    expect(triggerDef.rows[0]?.pg_get_triggerdef).toContain('BEFORE INSERT ON');
    expect(triggerDef.rows[0]?.pg_get_triggerdef).toContain('FOR EACH ROW');

    const source = await pool.query<{ prosrc: string }>(
      `SELECT p.prosrc FROM pg_trigger AS t
         JOIN pg_proc AS p ON p.oid = t.tgfoid
        WHERE t.tgrelid = '${schema}.usage_events'::regclass
          AND t.tgname = 'usage_events_require_open_reservation'`,
    );
    expect(source.rows[0]?.prosrc).toContain('FOR UPDATE');
  });

  it('rejects usage events once the reservation is no longer open', async () => {
    const tenantId = await tenant('ledger-open-reservation-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'open-reservation', 10, 1000);
    await usageEvent(tenantId, reservationId, 'open-reservation-e1', 5, 500);
    await settleReservation(tenantId, reservationId);

    await expect(
      usageEvent(tenantId, reservationId, 'open-reservation-late', 1, 100),
    ).rejects.toThrow('is not open');
  });

  it('rejects a settlement whose currency differs from the ledger account', async () => {
    const tenantId = await tenant('ledger-currency-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'currency', 10, 1000);
    await usageEvent(tenantId, reservationId, 'currency-e1', 2, 200);

    await expect(
      pool.query(
        `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id, currency)
         VALUES ($1, $2, 'EUR')`,
        [tenantId, reservationId],
      ),
    ).rejects.toThrow('does not match ledger account currency');
  });

  it('requires an explicit settlement currency', async () => {
    const tenantId = await tenant('ledger-currency-required-tenant');
    const accountId = await ledgerAccount(tenantId, 100, 100000);
    const reservationId = await openReservation(tenantId, accountId, 'currency-required', 10, 1000);
    await usageEvent(tenantId, reservationId, 'currency-required-e1', 2, 200);

    await expect(
      pool.query(
        `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id)
         VALUES ($1, $2)`,
        [tenantId, reservationId],
      ),
    ).rejects.toThrow('settlement currency is required');
  });

  it('reports a duplicate reservation instead of a budget failure on key reuse', async () => {
    const tenantId = await tenant('ledger-duplicate-tenant');
    const accountId = await ledgerAccount(tenantId, 10, 1000);
    await openReservation(tenantId, accountId, 'duplicate', 10, 1000);

    const retry = () =>
      pool.query(
        `INSERT INTO "${schema}".usage_reservations
           (tenant_id, account_id, idempotency_key, requested_units, requested_cost_micros)
         VALUES ($1, $2, 'duplicate', 10, 1000)`,
        [tenantId, accountId],
      );
    await expect(retry()).rejects.toThrow('duplicate reservation');
    await expect(retry()).rejects.toMatchObject({ code: '23505' });
  });

  it('rejects a reservation that references another tenant ledger account', async () => {
    const tenantA = await tenant('ledger-cross-account-a');
    const tenantB = await tenant('ledger-cross-account-b');
    const accountIdA = await ledgerAccount(tenantA, 100, 100000);

    await expect(
      pool.query(
        `INSERT INTO "${schema}".usage_reservations
           (tenant_id, account_id, idempotency_key, requested_units, requested_cost_micros)
         VALUES ($1, $2, 'cross-account', 1, 0)`,
        [tenantB, accountIdA],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('rejects a usage event that references another tenant reservation', async () => {
    const tenantA = await tenant('ledger-cross-event-a');
    const tenantB = await tenant('ledger-cross-event-b');
    const accountIdA = await ledgerAccount(tenantA, 100, 100000);
    const reservationIdA = await openReservation(tenantA, accountIdA, 'cross-event', 10, 1000);

    await expect(
      pool.query(
        `INSERT INTO "${schema}".usage_events
           (tenant_id, reservation_id, kind, units, cost_micros, idempotency_key)
         VALUES ($1, $2, 'model', 1, 100, 'cross-event-e1')`,
        [tenantB, reservationIdA],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('rejects a settlement that references another tenant reservation', async () => {
    const tenantA = await tenant('ledger-cross-settlement-a');
    const tenantB = await tenant('ledger-cross-settlement-b');
    const accountIdA = await ledgerAccount(tenantA, 100, 100000);
    const reservationIdA = await openReservation(tenantA, accountIdA, 'cross-settlement', 10, 1000);

    await expect(
      pool.query(
        `INSERT INTO "${schema}".usage_settlements (tenant_id, reservation_id, currency)
         VALUES ($1, $2, 'USD')`,
        [tenantB, reservationIdA],
      ),
    ).rejects.toMatchObject({ code: '23503' });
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
