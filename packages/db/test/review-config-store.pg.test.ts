import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { openReviewConfigStore } from '../src/review-config-store.js';
import { TenantDatabaseError } from '../src/tenant-database.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const head = 'a'.repeat(40),
  base = 'b'.repeat(40),
  blobSha = 'd'.repeat(40);

describe.runIf(enabled)('review configuration store on PostgreSQL 16', () => {
  it('binds an admitted capture once and rejects suspension even with an active Planner installation', async () => {
    const f = await startSnapshotAdmissionFixture();
    try {
      const a = await f.seedBinding();
      const planner = await f.seedBinding({ tenantId: a.tenantId, app: 'planner' });
      for (const table of ['repository_config_snapshots', 'review_execution_evidence'])
        await f.postgres.admin.query(
          `GRANT SELECT, INSERT ON ${f.table(table)} TO snapshot_admission_service`,
        );
      await f.postgres.admin.query(
        `GRANT UPDATE (id) ON ${f.table('repository_config_snapshots')} TO snapshot_admission_service`,
      );
      const capture = {
        schemaVersion: 1,
        app: 'review' as const,
        installationId: a.githubInstallationId,
        repositoryId: a.githubRepositoryId,
        owner: a.owner,
        repo: a.repo,
        pullNumber: 7,
        headSha: head,
        baseSha: base,
        mergeBaseSha: 'c'.repeat(40),
        files: [],
        diff: 'diff\n',
      };
      const receipt = await openCommitSnapshotStore(f.database).admit(
        {
          tenantId: a.tenantId,
          repositoryId: a.repositoryId,
          app: 'review',
          pullNumber: 7,
          expectedHeadSha: head,
        },
        async () => ({
          snapshot: {
            ...capture,
            contentHash: createHash('sha256').update(JSON.stringify(capture)).digest('hex'),
          },
          pullRequest: {
            title: 'Fixture',
            authorLogin: 'author',
            baseRef: 'main',
            headRef: 'topic',
            state: 'open',
          },
        }),
      );
      const store = openReviewConfigStore(f.database);
      const key = { tenantId: a.tenantId, runId: receipt.runId, expectedHeadSha: head };
      const inspected = await store.inspect(key);
      expect(inspected).toEqual({
        baseBranch: 'main',
        baseSha: base,
        repositoryId: a.repositoryId,
        snapshotId: receipt.snapshotId,
        bound: null,
      });
      const value = {
        ...inspected,
        blobSha,
        configuration: { schemaVersion: 1 as const, agents: ['reviewer'] },
      };
      await expect(store.inspect({ ...key, tenantId: randomUUID() })).rejects.toThrow();
      // A suspension can land while the worker fetches the pinned blob.
      await f.postgres.admin.query(
        `UPDATE ${f.table('installations')} SET suspended_at=now() WHERE id=$1`,
        [a.installationId],
      );
      const activePlanner = await f.postgres.admin.query(
        `SELECT id FROM ${f.table('installations')} WHERE tenant_id=$1 AND id=$2 AND app_namespace='planner' AND suspended_at IS NULL`,
        [a.tenantId, planner.installationId],
      );
      expect(activePlanner.rowCount).toBe(1);
      for (const operation of [() => store.inspect(key), () => store.bind(key, value)]) {
        const result = operation();
        await expect(result).rejects.toBeInstanceOf(TenantDatabaseError);
        await expect(result).rejects.toHaveProperty('reason', 'unavailable');
      }
      await f.postgres.admin.query(
        `UPDATE ${f.table('installations')} SET suspended_at=NULL WHERE id=$1`,
        [a.installationId],
      );
      expect((await store.inspect(key)).bound).toBeNull();
      await expect(
        store.bind(key, {
          ...inspected,
          baseSha: 'e'.repeat(40),
          blobSha,
          configuration: { schemaVersion: 1 },
        }),
      ).rejects.toThrow();
      await f.postgres.admin.query(
        `UPDATE ${f.table('review_runs')} SET status='completed' WHERE tenant_id=$1 AND id=$2`,
        [a.tenantId, receipt.runId],
      );
      await expect(
        store.bind(key, { ...inspected, blobSha, configuration: { schemaVersion: 1 } }),
      ).rejects.toThrow();
      await f.postgres.admin.query(
        `UPDATE ${f.table('review_runs')} SET status='admitted' WHERE tenant_id=$1 AND id=$2`,
        [a.tenantId, receipt.runId],
      );
      const [first, second] = await Promise.all([store.bind(key, value), store.bind(key, value)]);
      expect(first).toEqual(second);
      expect(first.bound.configId).toMatch(/^[0-9a-f-]{36}$/);
      expect(await store.inspect(key)).toEqual(first);
      await expect(store.bind(key, { ...value, blobSha: 'e'.repeat(40) })).rejects.toThrow();
      await f.postgres.admin.query(
        `UPDATE ${f.table('review_runs')} SET status='completed' WHERE tenant_id=$1 AND id=$2`,
        [a.tenantId, receipt.runId],
      );
      expect(await store.bind(key, value)).toEqual(first);
      expect(
        (
          await f.postgres.admin.query(
            `SELECT count(*)::int AS count FROM ${f.table('repository_config_snapshots')} WHERE tenant_id=$1`,
            [a.tenantId],
          )
        ).rows[0],
      ).toEqual({ count: 1 });
    } finally {
      await f.close();
    }
  }, 120_000);
});
