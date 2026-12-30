import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { discoverMigrations } from '../src/migrations.js';
import { withMigrationFixture } from './support/migration-fixture.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS']);
const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
const MAX_SAFE_INTEGER = 9_007_199_254_740_991;

describe.runIf(enabled)('review unit quote inputs on PostgreSQL', () => {
  it('retains v1 inputs, preserves legacy rows, enforces exact arithmetic and guards rollback', async () => {
    await withMigrationFixture(directory, async (f) => {
      const migrations = discoverMigrations(directory);
      const migrationIndex = migrations.findIndex((migration) => migration.version === '0074');
      expect(migrationIndex).toBeGreaterThanOrEqual(0);
      const suffix = migrations.length - migrationIndex;

      await f.up();
      const applied = await f.catalog();
      await f.down(suffix);
      const prior = await f.catalog();

      const t = (name: string) => `"${f.schema}"."${name}"`;
      const tenant = randomUUID();
      const other = randomUUID();
      const org = randomUUID();
      const installation = randomUUID();
      const repo = randomUUID();
      const pr = randomUUID();
      const snapshot = randomUUID();
      const run = randomUUID();
      const sha = 'a'.repeat(40);

      await f.admin.query(
        `INSERT INTO ${t('tenants')} (id, slug, name) VALUES ($1::uuid, $1::uuid::text, 'A'), ($2::uuid, $2::uuid::text, 'B')`,
        [tenant, other],
      );
      const accounts = await f.admin.query<{ id: string; tenant_id: string }>(
        `INSERT INTO ${t('usage_ledger_accounts')} (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units)
         VALUES ($1, 100, 1000, 0), ($2, 100, 1000, 0)
         RETURNING id, tenant_id`,
        [tenant, other],
      );
      const accountA = accounts.rows.find((row) => row.tenant_id === tenant)!.id;
      const accountB = accounts.rows.find((row) => row.tenant_id === other)!.id;

      await f.admin.query(
        `INSERT INTO ${t('organizations')} (id, tenant_id, github_org_id, login) VALUES ($1, $2, 1, 'fixture')`,
        [org, tenant],
      );
      await f.admin.query(
        `INSERT INTO ${t('installations')} (id, tenant_id, organization_id, github_installation_id, app_slug) VALUES ($1, $2, $3, 1, 'fixture')`,
        [installation, tenant, org],
      );
      await f.admin.query(
        `INSERT INTO ${t('repositories')} (id, tenant_id, organization_id, installation_id, github_repo_id, full_name) VALUES ($1, $2, $3, $4, 1, 'fixture/repo')`,
        [repo, tenant, org, installation],
      );
      await f.admin.query(
        `INSERT INTO ${t('pull_requests')} (id, tenant_id, repository_id, github_pr_number, title, author_login, base_ref, head_ref, state) VALUES ($1, $2, $3, 1, 'Fixture', 'fixture', 'main', 'branch', 'closed')`,
        [pr, tenant, repo],
      );
      await f.admin.query(
        `INSERT INTO ${t('commit_snapshots')} (id, tenant_id, repository_id, pull_request_id, head_sha) VALUES ($1, $2, $3, $4, $5)`,
        [snapshot, tenant, repo, pr, sha],
      );
      await f.admin.query(
        `INSERT INTO ${t('review_runs')} (id, tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha, status) VALUES ($1, $2, $3, $4, $5, $6, 'completed')`,
        [run, tenant, repo, pr, snapshot, sha],
      );

      // Insert a legacy row before applying 0074; its inputs must remain unknown (NULL).
      await f.admin.query(
        `INSERT INTO ${t('review_unit_quotes')} (tenant_id, account_id, idempotency_key, quoted_units, quoted_cost_micros, formula_version)
         VALUES ($1, $2, 'legacy-quote', 5, 100, 'v1')`,
        [tenant, accountA],
      );

      await f.up();
      expect(await f.catalog()).toEqual(applied);

      const legacyRead = await f.admin.query<{
        quoted_units: string;
        quoted_cost_micros: string;
        formula_version: string;
        additions: string | null;
        deletions: string | null;
        preset_depth_factor: string | null;
      }>(
        `SELECT quoted_units, quoted_cost_micros, formula_version, additions, deletions, preset_depth_factor
         FROM ${t('review_unit_quotes')}
         WHERE tenant_id = $1 AND idempotency_key = 'legacy-quote'`,
        [tenant],
      );
      expect(legacyRead.rows).toEqual([
        {
          quoted_units: '5.0000',
          quoted_cost_micros: '100',
          formula_version: 'v1',
          additions: null,
          deletions: null,
          preset_depth_factor: null,
        },
      ]);

      // The fixture helper refuses rollback on populated tables. Exercise this
      // data-bearing rollback directly as the migration owner, and keep history
      // in sync so fixture.up() can reapply 0074 below.
      const down = await readFile(
        new URL('../migrations/0074_quote_inputs.down.sql', import.meta.url),
        'utf8',
      );
      const rollbackOwner = await f.worker.connect();
      try {
        await rollbackOwner.query('BEGIN');
        await rollbackOwner.query(`SET LOCAL search_path TO "${f.schema}", pg_catalog`);
        await rollbackOwner.query(down);
        await rollbackOwner.query(
          `DELETE FROM "${f.schema}".schema_migrations WHERE version = '0074'`,
        );
        await rollbackOwner.query('COMMIT');
      } catch (error) {
        await rollbackOwner.query('ROLLBACK');
        throw error;
      } finally {
        rollbackOwner.release();
      }
      expect(await f.catalog()).toEqual(prior);
      await f.up();
      expect(await f.catalog()).toEqual(applied);

      const insertWithInputs = `INSERT INTO ${t('review_unit_quotes')}
        (tenant_id, account_id, review_run_id, idempotency_key, quoted_units, quoted_cost_micros, formula_version, additions, deletions, preset_depth_factor)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`;

      // Partial inputs must be rejected (all or none).
      for (const [key, additions, deletions, factor] of [
        ['partial-only-additions', 7, null, null],
        ['partial-only-deletions', null, 3, null],
        ['partial-only-factor', null, null, 2],
        ['partial-missing-additions', null, 3, 2],
        ['partial-missing-deletions', 7, null, 2],
        ['partial-missing-factor', 7, 3, null],
      ] as const) {
        await expect(
          f.admin.query(insertWithInputs, [
            tenant,
            accountA,
            null,
            key,
            20,
            100,
            'v1',
            additions,
            deletions,
            factor,
          ]),
        ).rejects.toMatchObject({ code: '23514' });
      }

      // Range checks must reject negative counts, zero/negative factor, and values above MAX_SAFE_INTEGER.
      for (const [key, additions, deletions, factor, units] of [
        ['neg-additions', -1, 3, 2, 4],
        ['neg-deletions', 7, -1, 2, 12],
        ['zero-factor', 7, 3, 0, 0],
        ['neg-factor', 7, 3, -2, -20],
        ['unsafe-additions', MAX_SAFE_INTEGER + 1, 0, 1, 0],
        ['unsafe-deletions', 0, MAX_SAFE_INTEGER + 1, 1, 0],
        ['unsafe-factor-zero-diff', 0, 0, MAX_SAFE_INTEGER + 1, 0],
      ] as const) {
        await expect(
          f.admin.query(insertWithInputs, [
            tenant,
            accountA,
            null,
            key,
            units,
            100,
            'v1',
            additions,
            deletions,
            factor,
          ]),
        ).rejects.toMatchObject({ code: '23514' });
      }

      // Inconsistent v1 quoted_units must be rejected, including fractional drift and bigint-overflowing inputs.
      for (const [key, additions, deletions, factor, units] of [
        ['mismatch-high', 7, 3, 2, 21],
        ['mismatch-low', 7, 3, 2, 19],
        ['mismatch-fractional', 7, 3, 2, '20.0001'],
        ['mismatch-zero-diff', 0, 0, 2, 1],
        ['mismatch-overflow-product', MAX_SAFE_INTEGER, MAX_SAFE_INTEGER, MAX_SAFE_INTEGER, 100],
      ] as const) {
        await expect(
          f.admin.query(insertWithInputs, [
            tenant,
            accountA,
            null,
            key,
            units,
            100,
            'v1',
            additions,
            deletions,
            factor,
          ]),
        ).rejects.toMatchObject({ code: '23514' });
      }

      // Zero diff with positive factor and zero quoted units is valid.
      await f.admin.query(insertWithInputs, [
        tenant,
        accountA,
        null,
        'zero-diff',
        0,
        0,
        'v1',
        0,
        0,
        2,
      ]);
      const zeroDiffRow = await f.admin.query<{
        quoted_units: string;
        additions: string;
        deletions: string;
        preset_depth_factor: string;
      }>(
        `SELECT quoted_units, additions, deletions, preset_depth_factor
         FROM ${t('review_unit_quotes')}
         WHERE tenant_id = $1 AND idempotency_key = 'zero-diff'`,
        [tenant],
      );
      expect(zeroDiffRow.rows).toEqual([
        { quoted_units: '0.0000', additions: '0', deletions: '0', preset_depth_factor: '2' },
      ]);

      // Non-v1 formula versions are not constrained by the v1 formula check.
      await f.admin.query(insertWithInputs, [
        tenant,
        accountA,
        null,
        'future-v2',
        99,
        100,
        'v2',
        7,
        3,
        2,
      ]);

      // Completed run whose recorded v1 calculation survives a subsequent factor change.
      // v1 formula: (additions + deletions) * presetDepthFactor = (7 + 3) * 2 = 20.
      const originalCalc = {
        additions: 7,
        deletions: 3,
        presetDepthFactor: 2,
        reviewUnits: (7 + 3) * 2,
      };
      await f.admin.query(insertWithInputs, [
        tenant,
        accountA,
        run,
        'completed-run-v1',
        originalCalc.reviewUnits,
        200,
        'v1',
        originalCalc.additions,
        originalCalc.deletions,
        originalCalc.presetDepthFactor,
      ]);

      // A later quote using a changed factor produces a different result without altering the completed run's row.
      const changedFactorCalc = {
        additions: 7,
        deletions: 3,
        presetDepthFactor: 5,
        reviewUnits: (7 + 3) * 5,
      };
      await f.admin.query(insertWithInputs, [
        tenant,
        accountA,
        null,
        'later-factor-v1',
        changedFactorCalc.reviewUnits,
        500,
        'v1',
        changedFactorCalc.additions,
        changedFactorCalc.deletions,
        changedFactorCalc.presetDepthFactor,
      ]);

      const completedRow = await f.admin.query<{
        review_run_id: string;
        formula_version: string;
        quoted_units: string;
        additions: string;
        deletions: string;
        preset_depth_factor: string;
      }>(
        `SELECT review_run_id, formula_version, quoted_units, additions, deletions, preset_depth_factor
         FROM ${t('review_unit_quotes')}
         WHERE tenant_id = $1 AND idempotency_key = 'completed-run-v1'`,
        [tenant],
      );
      expect(completedRow.rows).toEqual([
        {
          review_run_id: run,
          formula_version: 'v1',
          quoted_units: '20.0000',
          additions: '7',
          deletions: '3',
          preset_depth_factor: '2',
        },
      ]);

      // Append-only guards remain intact for updates, deletes and truncates.
      for (const statement of [
        `UPDATE ${t('review_unit_quotes')} SET preset_depth_factor = 5 WHERE idempotency_key = 'completed-run-v1'`,
        `UPDATE ${t('review_unit_quotes')} SET additions = 1, deletions = 1, preset_depth_factor = 1, quoted_units = 2 WHERE idempotency_key = 'legacy-quote'`,
        `DELETE FROM ${t('review_unit_quotes')} WHERE idempotency_key = 'completed-run-v1'`,
        `TRUNCATE ${t('review_unit_quotes')}`,
      ]) {
        await expect(f.admin.query(statement)).rejects.toThrow('append-only');
      }

      // Rollback refuses to discard retained inputs across all tenants.
      const owner = await f.worker.connect();
      try {
        await owner.query('BEGIN');
        await owner.query(`SET LOCAL search_path TO "${f.schema}", pg_catalog`);
        await expect(owner.query(down)).rejects.toMatchObject({
          code: '23514',
          message: 'cannot discard retained review unit quote inputs',
        });
        await owner.query('ROLLBACK');
      } finally {
        owner.release();
      }
      expect(await f.catalog()).toEqual(applied);

      // Tenant RLS policies remain intact for non-bypass roles.
      const role = `quote_inputs_test_${randomUUID().replaceAll('-', '')}`;
      await f.admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      try {
        await f.admin.query(`GRANT USAGE ON SCHEMA "${f.schema}" TO ${role}`);
        await f.admin.query(
          `GRANT SELECT, INSERT, UPDATE, DELETE ON ${t('review_unit_quotes')} TO ${role}`,
        );
        const client = await f.admin.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL ROLE ${role}`);
          await client.query("SELECT set_config('app.tenant_id', $1, true)", [other]);
          const otherRows = await client.query<{ idempotency_key: string }>(
            `SELECT idempotency_key FROM ${t('review_unit_quotes')}`,
          );
          expect(otherRows.rows).toEqual([]);
          await expect(
            client.query(insertWithInputs, [
              tenant,
              accountA,
              null,
              'forged-tenant',
              20,
              100,
              'v1',
              7,
              3,
              2,
            ]),
          ).rejects.toMatchObject({ code: '42501' });
          await client.query('ROLLBACK');

          await client.query('BEGIN');
          await client.query(`SET LOCAL ROLE ${role}`);
          await client.query("SELECT set_config('app.tenant_id', $1, true)", [other]);
          await client.query(insertWithInputs, [
            other,
            accountB,
            null,
            'other-tenant-own',
            20,
            100,
            'v1',
            7,
            3,
            2,
          ]);
          const visible = await client.query<{ idempotency_key: string }>(
            `SELECT idempotency_key FROM ${t('review_unit_quotes')}`,
          );
          expect(visible.rows).toEqual([{ idempotency_key: 'other-tenant-own' }]);
          await client.query('ROLLBACK');
        } finally {
          client.release();
        }
      } finally {
        await f.admin.query(`DROP OWNED BY ${role}`);
        await f.admin.query(`DROP ROLE ${role}`);
      }
    });
  }, 120_000);
});
