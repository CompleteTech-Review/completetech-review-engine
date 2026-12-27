import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { createSharedContextArtifactRepository } from '../src/shared-context-artifact-store.js';
import { createDerivedContextLineageWriter } from '../src/derived-context-lineage.js';
import type { TenantDatabase } from '../src/tenant-database.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const head = 'a'.repeat(40);

describe.runIf(enabled)('derived context lineage', () => {
  it('records branches and retries, rejecting mismatched identity and bytes without writes', async () => {
    const f = await startSnapshotAdmissionFixture();
    try {
      for (const table of ['context_snapshots', 'shared_context_artifacts'])
        await f.postgres.admin.query(
          `GRANT SELECT, INSERT ON ${f.table(table)} TO snapshot_admission_service`,
        );
      const b = await f.seedBinding();
      const capture = {
        schemaVersion: 1,
        app: b.app,
        installationId: b.githubInstallationId,
        repositoryId: b.githubRepositoryId,
        owner: b.owner,
        repo: b.repo,
        pullNumber: 7,
        headSha: head,
        baseSha: 'b'.repeat(40),
        mergeBaseSha: 'c'.repeat(40),
        files: [],
        diff: '',
      };
      const captureHash = hash(JSON.stringify(capture));
      const admitted = await openCommitSnapshotStore(f.database).admit(
        {
          tenantId: b.tenantId,
          repositoryId: b.repositoryId,
          app: b.app,
          pullNumber: 7,
          expectedHeadSha: head,
        },
        async () => ({
          snapshot: { ...capture, contentHash: captureHash },
          pullRequest: {
            title: 'Fixture',
            authorLogin: 'author',
            baseRef: 'main',
            headRef: 'topic',
            state: 'open',
          },
        }),
      );
      const binding = {
        tenantId: b.tenantId,
        runId: admitted.runId,
        snapshotId: admitted.snapshotId,
        repositoryId: b.repositoryId,
        pullNumber: 7,
        headSha: head,
        app: b.app,
        installationId: b.installationId,
        githubAppId: b.githubAppId,
        githubInstallationId: b.githubInstallationId,
        githubRepositoryId: b.githubRepositoryId,
        owner: b.owner,
        repo: b.repo,
      };
      const text =
        'ctr-shared-pr-context-v1\n' +
        JSON.stringify({ formatVersion: 1, binding, captureContentHash: captureHash });
      const rootStore = createSharedContextArtifactRepository(
        f.database,
        {
          async seal(bytes) {
            return bytes;
          },
          async open(bytes) {
            return bytes;
          },
        },
        '2099-01-01T00:00:00.000Z',
      );
      await rootStore.getOrCreate({ tenantId: b.tenantId, runId: admitted.runId }, async () => ({
        formatVersion: 1,
        encodedContext: text,
        contextHash: hash(text),
        byteLength: Buffer.byteLength(text),
      }));
      const root = (
        await f.postgres.admin.query(
          `SELECT id FROM ${f.table('context_snapshots')} WHERE review_run_id=$1`,
          [admitted.runId],
        )
      ).rows[0].id as string;
      const writer = createDerivedContextLineageWriter(f.database);
      const request = {
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        parentId: root,
        id: randomUUID(),
        encodedBytes: Buffer.from('sensitive derived context'),
      };
      const first = await writer.write(request);
      expect(first).toEqual({ id: request.id, contentHash: hash('sensitive derived context') });
      const second = { ...request, id: randomUUID(), encodedBytes: Buffer.from('second child') };
      await writer.write(second);
      const grandchild = {
        ...request,
        id: randomUUID(),
        parentId: request.id,
        encodedBytes: Buffer.from('grandchild'),
      };
      await writer.write(grandchild);
      const concurrent = { ...request, id: randomUUID() };
      expect(await Promise.all([writer.write(concurrent), writer.write(concurrent)])).toEqual([
        { id: concurrent.id, contentHash: first.contentHash },
        { id: concurrent.id, contentHash: first.contentHash },
      ]);
      const count = async () =>
        Number(
          (await f.postgres.admin.query(`SELECT count(*) FROM ${f.table('context_snapshots')}`))
            .rows[0].count,
        );
      expect(await count()).toBe(5);
      const other = await f.seedBinding({ tenantId: b.tenantId });
      const otherCapture = {
        ...capture,
        installationId: other.githubInstallationId,
        repositoryId: other.githubRepositoryId,
        owner: other.owner,
        repo: other.repo,
      };
      const otherRun = await openCommitSnapshotStore(f.database).admit(
        {
          tenantId: b.tenantId,
          repositoryId: other.repositoryId,
          app: other.app,
          pullNumber: 7,
          expectedHeadSha: head,
        },
        async () => ({
          snapshot: { ...otherCapture, contentHash: hash(JSON.stringify(otherCapture)) },
          pullRequest: {
            title: 'Other',
            authorLogin: 'author',
            baseRef: 'main',
            headRef: 'topic',
            state: 'open',
          },
        }),
      );
      const otherRoot = randomUUID();
      await f.database.transaction(b.tenantId, async (q) => {
        await q.query(
          'INSERT INTO context_snapshots(id,tenant_id,review_run_id,head_sha,content_hash) VALUES($1,$2,$3,$4,$5)',
          [otherRoot, b.tenantId, otherRun.runId, head, hash('other root')],
        );
      });
      expect(await count()).toBe(6);
      const wrongTenant = await f.seedBinding();
      for (const bad of [
        { ...request, id: randomUUID(), parentId: randomUUID() },
        { ...request, id: randomUUID(), runId: randomUUID() },
        { ...request, id: randomUUID(), runId: otherRun.runId },
        { ...request, id: randomUUID(), parentId: otherRoot },
        { ...request, runId: otherRun.runId, parentId: otherRoot },
        { ...request, id: randomUUID(), tenantId: wrongTenant.tenantId },
        { ...request, id: randomUUID(), headSha: 'b'.repeat(40) },
        { ...request, encodedBytes: Buffer.from('changed') },
        { ...request, parentId: second.id },
        { ...request, id: randomUUID(), encodedBytes: Buffer.alloc(0) },
        { ...request, id: randomUUID(), encodedBytes: Buffer.alloc(4 * 1024 * 1024 + 1) },
      ]) {
        await expect(writer.write(bad)).rejects.toThrow();
        expect(await count()).toBe(6);
      }
      const aborted = new AbortController();
      aborted.abort();
      await expect(writer.write({ ...request, id: randomUUID() }, aborted.signal)).rejects.toThrow(
        'Derived context lineage unavailable',
      );
      expect(await count()).toBe(6);
      const failingDatabase: TenantDatabase = {
        ...f.database,
        transaction(tenantId, operation, signal) {
          return f.database.transaction(
            tenantId,
            async (q) => {
              await operation(q);
              throw new Error('simulated transaction failure');
            },
            signal,
          );
        },
      };
      const afterFailure = { ...request, id: randomUUID() };
      await expect(
        createDerivedContextLineageWriter(failingDatabase).write(afterFailure),
      ).rejects.toThrow('Derived context lineage unavailable');
      expect(await count()).toBe(6);
      await expect(writer.write(afterFailure)).resolves.toEqual({
        id: afterFailure.id,
        contentHash: first.contentHash,
      });
      expect(await count()).toBe(7);
      const rows = await f.postgres.admin.query(
        `SELECT id,parent_id,content_hash,row_to_json(c)::text AS metadata FROM ${f.table('context_snapshots')} c WHERE id=ANY($1::uuid[])`,
        [[request.id, second.id, grandchild.id]],
      );
      expect(rows.rows.find((row) => row.id === grandchild.id)?.parent_id).toBe(request.id);
      expect(JSON.stringify(rows.rows)).not.toContain('sensitive derived context');
    } finally {
      await f.close();
    }
  }, 60000);
});
