import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const migration = (name: string) =>
  readFile(fileURLToPath(new URL(`../migrations/${name}`, import.meta.url)), 'utf8');

describe.runIf(enabled)('base branch migration on PostgreSQL', () => {
  it('keeps legacy provenance unknown and refuses a destructive rollback across tenants', async () => {
    const fixture = await startSnapshotAdmissionFixture();
    try {
      const row = await fixture.seedBinding();
      const pr = await fixture.postgres.admin.query(
        `INSERT INTO ${fixture.table('pull_requests')}
         (tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
         VALUES($1,$2,7,'legacy','author','mutable','topic','open') RETURNING id`,
        [row.tenantId, row.repositoryId],
      );
      await fixture.postgres.admin.query(
        `INSERT INTO ${fixture.table('commit_snapshots')}(tenant_id,repository_id,pull_request_id,head_sha)
         VALUES($1,$2,$3,$4)`,
        [row.tenantId, row.repositoryId, pr.rows[0]!.id, 'a'.repeat(40)],
      );
      const legacy = await fixture.postgres.admin.query(
        `SELECT capture_base_ref FROM ${fixture.table('commit_snapshots')} WHERE tenant_id=$1`,
        [row.tenantId],
      );
      expect(legacy.rows).toEqual([{ capture_base_ref: null }]);
      const down = await migration('0044_snapshot_base_ref.down.sql');
      const up = await migration('0044_snapshot_base_ref.sql');
      const client = await fixture.postgres.worker.connect();
      try {
        const begin = async () => {
          await client.query('BEGIN');
          await client.query(`SET LOCAL search_path TO "${fixture.schema}",pg_catalog`);
        };
        await begin();
        await client.query(down);
        await client.query(up);
        await client.query('COMMIT');
        expect(
          (
            await fixture.postgres.admin.query(
              `SELECT capture_base_ref FROM ${fixture.table('commit_snapshots')} WHERE tenant_id=$1`,
              [row.tenantId],
            )
          ).rows,
        ).toEqual([{ capture_base_ref: null }]);
        await fixture.postgres.admin.query(
          `UPDATE ${fixture.table('commit_snapshots')} SET capture_base_ref='retained' WHERE tenant_id=$1`,
          [row.tenantId],
        );
        await begin();
        await expect(client.query(down)).rejects.toMatchObject({ code: '23514' });
        await client.query('ROLLBACK');
        const flags = await fixture.postgres.admin.query(
          `SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass`,
          [fixture.table('commit_snapshots')],
        );
        expect(flags.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
        expect(
          (
            await fixture.postgres.admin.query(
              `SELECT capture_base_ref FROM ${fixture.table('commit_snapshots')} WHERE tenant_id=$1`,
              [row.tenantId],
            )
          ).rows,
        ).toEqual([{ capture_base_ref: 'retained' }]);
      } finally {
        client.release();
      }
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
