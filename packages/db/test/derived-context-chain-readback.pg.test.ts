import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { createDerivedContextChainReadbackReader } from '../src/derived-context-chain-readback.js';
import { createDerivedContextLineageWriter } from '../src/derived-context-lineage.js';
import { createSharedContextArtifactRepository } from '../src/shared-context-artifact-store.js';
import type { TenantDatabase } from '../src/tenant-database.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const head = 'a'.repeat(40);
const GENERIC_ERROR = /^Derived context chain readback unavailable$/;

describe.runIf(enabled)('derived context chain readback (restricted postgres)', () => {
  it('replays a three-generation chain and rejects tampered lineage without writes', async () => {
    const f = await startSnapshotAdmissionFixture();
    try {
      for (const table of ['context_snapshots', 'shared_context_artifacts']) {
        await f.postgres.admin.query(
          `GRANT SELECT, INSERT ON ${f.table(table)} TO snapshot_admission_service`,
        );
      }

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
      const rootId = rootRow.id as string;
      const pullRequestId = rootRow.pull_request_id as string;

      const writer = createDerivedContextLineageWriter(f.database);
      const gen1Bytes = Buffer.from('restricted-chain-gen-1-payload');
      const gen2Bytes = Buffer.from('restricted-chain-gen-2-payload');
      const gen3Bytes = Buffer.from('restricted-chain-gen-3-payload');
      const siblingBytes = Buffer.from('restricted-chain-sibling-payload');

      const gen1 = {
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        parentId: rootId,
        id: randomUUID(),
        encodedBytes: gen1Bytes,
      };
      const gen2 = {
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        parentId: gen1.id,
        id: randomUUID(),
        encodedBytes: gen2Bytes,
      };
      const gen3 = {
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        parentId: gen2.id,
        id: randomUUID(),
        encodedBytes: gen3Bytes,
      };
      const sibling = {
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        parentId: gen1.id,
        id: randomUUID(),
        encodedBytes: siblingBytes,
      };

      const writtenGen1 = await writer.write(gen1);
      const writtenGen2 = await writer.write(gen2);
      const writtenGen3 = await writer.write(gen3);
      await writer.write(sibling);

      const count = async () =>
        Number(
          (await f.postgres.admin.query(`SELECT count(*) FROM ${f.table('context_snapshots')}`))
            .rows[0].count,
        );
      expect(await count()).toBe(5);

      // Reopen a fresh reader instance to simulate replay.
      const reader = createDerivedContextChainReadbackReader(f.database);
      const validChain = [
        { id: gen1.id, encodedBytes: Buffer.from(gen1Bytes) },
        { id: gen2.id, encodedBytes: Buffer.from(gen2Bytes) },
        { id: gen3.id, encodedBytes: Buffer.from(gen3Bytes) },
      ];
      const baseRequest = {
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        rootId,
        chain: validChain,
      };

      const verified = await reader.read(baseRequest);
      expect(verified).toEqual({
        tenantId: b.tenantId,
        runId: admitted.runId,
        headSha: head,
        rootId,
        repositoryId: b.repositoryId,
        pullRequestId,
        pullRequestNumber: 7,
        commitSnapshotId: admitted.snapshotId,
        snapshots: [
          {
            id: gen1.id,
            tenantId: b.tenantId,
            runId: admitted.runId,
            headSha: head,
            parentId: rootId,
            repositoryId: b.repositoryId,
            pullRequestId,
            pullRequestNumber: 7,
            commitSnapshotId: admitted.snapshotId,
            contentHash: hash(gen1Bytes),
          },
          {
            id: gen2.id,
            tenantId: b.tenantId,
            runId: admitted.runId,
            headSha: head,
            parentId: gen1.id,
            repositoryId: b.repositoryId,
            pullRequestId,
            pullRequestNumber: 7,
            commitSnapshotId: admitted.snapshotId,
            contentHash: hash(gen2Bytes),
          },
          {
            id: gen3.id,
            tenantId: b.tenantId,
            runId: admitted.runId,
            headSha: head,
            parentId: gen2.id,
            repositoryId: b.repositoryId,
            pullRequestId,
            pullRequestNumber: 7,
            commitSnapshotId: admitted.snapshotId,
            contentHash: hash(gen3Bytes),
          },
        ],
      });
      expect(verified.snapshots.map((s) => s.parentId)).toEqual([rootId, gen1.id, gen2.id]);
      expect(verified.snapshots.map((s) => s.contentHash)).toEqual([
        writtenGen1.contentHash,
        writtenGen2.contentHash,
        writtenGen3.contentHash,
      ]);
      expect(Object.isFrozen(verified)).toBe(true);
      expect(Object.isFrozen(verified.snapshots)).toBe(true);
      expect(JSON.stringify(verified)).not.toContain('restricted-chain-');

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
      expect(await count()).toBe(5);

      const badRequests = [
        // Sibling substitution with its own valid bytes in place of gen2 (breaks gen3 parent link).
        {
          ...baseRequest,
          chain: [
            { id: gen1.id, encodedBytes: Buffer.from(gen1Bytes) },
            { id: sibling.id, encodedBytes: Buffer.from(siblingBytes) },
            { id: gen3.id, encodedBytes: Buffer.from(gen3Bytes) },
          ],
        },
        // Sibling substitution with its own valid bytes in place of gen3 (fails gen3 parent link).
        {
          ...baseRequest,
          chain: [
            { id: gen1.id, encodedBytes: Buffer.from(gen1Bytes) },
            { id: gen2.id, encodedBytes: Buffer.from(gen2Bytes) },
            { id: sibling.id, encodedBytes: Buffer.from(siblingBytes) },
          ],
        },
        // Omitted middle link.
        {
          ...baseRequest,
          chain: [
            { id: gen1.id, encodedBytes: Buffer.from(gen1Bytes) },
            { id: gen3.id, encodedBytes: Buffer.from(gen3Bytes) },
          ],
        },
        // Reordered generations (gen2 before gen1).
        {
          ...baseRequest,
          chain: [
            { id: gen2.id, encodedBytes: Buffer.from(gen2Bytes) },
            { id: gen1.id, encodedBytes: Buffer.from(gen1Bytes) },
            { id: gen3.id, encodedBytes: Buffer.from(gen3Bytes) },
          ],
        },
        // Reordered generations (gen3 before gen2).
        {
          ...baseRequest,
          chain: [
            { id: gen1.id, encodedBytes: Buffer.from(gen1Bytes) },
            { id: gen3.id, encodedBytes: Buffer.from(gen3Bytes) },
            { id: gen2.id, encodedBytes: Buffer.from(gen2Bytes) },
          ],
        },
        // Different tenant.
        {
          ...baseRequest,
          tenantId: otherTenant.tenantId,
        },
        // Different run sharing the head SHA.
        {
          ...baseRequest,
          runId: otherRun.runId,
        },
      ];

      for (const bad of badRequests) {
        await expect(reader.read(bad)).rejects.toThrow(GENERIC_ERROR);
        expect(await count()).toBe(5);
      }

      const aborted = new AbortController();
      aborted.abort();
      await expect(reader.read(baseRequest, aborted.signal)).rejects.toThrow(GENERIC_ERROR);
      expect(await count()).toBe(5);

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
        createDerivedContextChainReadbackReader(failingDatabase).read(baseRequest),
      ).rejects.toThrow(GENERIC_ERROR);
      expect(await count()).toBe(5);
    } finally {
      await f.close();
    }
  }, 60000);
});
