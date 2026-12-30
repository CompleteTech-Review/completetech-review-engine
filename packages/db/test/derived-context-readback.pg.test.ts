import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { createSharedContextArtifactRepository } from '../src/shared-context-artifact-store.js';
import { createDerivedContextLineageWriter } from '../src/derived-context-lineage.js';
import { createDerivedContextReadbackReader } from '../src/derived-context-readback.js';
import type { TenantDatabase } from '../src/tenant-database.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const head = 'a'.repeat(40);

describe.runIf(enabled)('derived context readback', () => {
  it('replays derived branches with matching identity and bytes, rejecting mismatches without writes', async () => {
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
      const rootRow = (
        await f.postgres.admin.query(
          `SELECT id, pull_request_id FROM ${f.table('context_snapshots')} WHERE review_run_id=$1`,
          [admitted.runId],
        )
      ).rows[0];
      const root = rootRow.id as string;
      const pullRequestId = rootRow.pull_request_id as string;

      const writer = createDerivedContextLineageWriter(f.database);
      const branchABytes = Buffer.from('sensitive branch a context');
      const branchBBytes = Buffer.from('sensitive branch b context');
      const branchA = {
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        parentId: root,
        id: randomUUID(),
        encodedBytes: branchABytes,
      };
      const branchB = {
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        parentId: root,
        id: randomUUID(),
        encodedBytes: branchBBytes,
      };
      const writtenA = await writer.write(branchA);
      const writtenB = await writer.write(branchB);

      const count = async () =>
        Number(
          (await f.postgres.admin.query(`SELECT count(*) FROM ${f.table('context_snapshots')}`))
            .rows[0].count,
        );
      expect(await count()).toBe(3);

      // Reopen a fresh reader instance to simulate replay.
      const reader = createDerivedContextReadbackReader(f.database);
      const validA = await reader.read({
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        id: branchA.id,
        expectedParentId: root,
        encodedBytes: Buffer.from(branchABytes),
      });
      expect(validA).toEqual({
        id: branchA.id,
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        parentId: root,
        repositoryId: b.repositoryId,
        pullRequestId,
        pullRequestNumber: 7,
        commitSnapshotId: admitted.snapshotId,
        contentHash: writtenA.contentHash,
      });
      expect(JSON.stringify(validA)).not.toContain('sensitive branch a context');

      const validB = await reader.read({
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        id: branchB.id,
        expectedParentId: root,
        encodedBytes: Buffer.from(branchBBytes),
      });
      expect(validB.contentHash).toBe(writtenB.contentHash);
      expect(validB.parentId).toBe(root);

      const otherTenant = await f.seedBinding();
      const otherRepo = await f.seedBinding({ tenantId: b.tenantId });
      const otherCapture = {
        ...capture,
        installationId: otherRepo.githubInstallationId,
        repositoryId: otherRepo.githubRepositoryId,
        owner: otherRepo.owner,
        repo: otherRepo.repo,
      };
      const otherRun = await openCommitSnapshotStore(f.database).admit(
        {
          tenantId: b.tenantId,
          repositoryId: otherRepo.repositoryId,
          app: otherRepo.app,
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
      expect(await count()).toBe(3);

      const baseRequest = {
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        id: branchA.id,
        expectedParentId: root,
        encodedBytes: Buffer.from(branchABytes),
      };

      for (const bad of [
        { ...baseRequest, expectedParentId: branchB.id },
        { ...baseRequest, encodedBytes: Buffer.from('changed bytes') },
        { ...baseRequest, encodedBytes: Buffer.alloc(0) },
        { ...baseRequest, encodedBytes: Buffer.alloc(4 * 1024 * 1024 + 1) },
        { ...baseRequest, tenantId: otherTenant.tenantId },
        { ...baseRequest, runId: otherRun.runId },
        { ...baseRequest, runId: randomUUID() },
        { ...baseRequest, headSha: 'b'.repeat(40) },
        { ...baseRequest, id: randomUUID() },
        { ...baseRequest, expectedParentId: branchA.id },
      ]) {
        await expect(reader.read(bad)).rejects.toThrow('Derived context readback unavailable');
        expect(await count()).toBe(3);
      }

      const aborted = new AbortController();
      aborted.abort();
      await expect(reader.read(baseRequest, aborted.signal)).rejects.toThrow(
        'Derived context readback unavailable',
      );
      expect(await count()).toBe(3);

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
      await expect(
        createDerivedContextReadbackReader(failingDatabase).read(baseRequest),
      ).rejects.toThrow('Derived context readback unavailable');
      expect(await count()).toBe(3);
    } finally {
      await f.close();
    }
  }, 60000);
});
