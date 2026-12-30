import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { createDerivedContextLineageWriter } from '../src/derived-context-lineage.js';
import { createDerivedContextReadbackReader } from '../src/derived-context-readback.js';
import { createSharedContextArtifactRepository } from '../src/shared-context-artifact-store.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const head = 'a'.repeat(40);

function gatePair<T>(operations: [() => Promise<T>, () => Promise<T>]): [Promise<T>, Promise<T>] {
  let readyCount = 0;
  let openGate!: () => void;
  let bothReady!: () => void;
  const gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    bothReady = resolve;
  });
  const start = async (operation: () => Promise<T>) => {
    readyCount += 1;
    if (readyCount === 2) bothReady();
    await gate;
    return operation();
  };
  const pair: [Promise<T>, Promise<T>] = [start(operations[0]), start(operations[1])];
  void ready.then(openGate);
  return pair;
}

describe.runIf(enabled)('derived context contention', () => {
  it('converges identical retries and keeps one coherent winner for conflicting writes', async () => {
    const f = await startSnapshotAdmissionFixture();
    try {
      for (const table of ['context_snapshots', 'shared_context_artifacts'])
        await f.postgres.admin.query(
          `GRANT SELECT, INSERT ON ${f.table(table)} TO snapshot_admission_service`,
        );
      const binding = await f.seedBinding();
      const capture = {
        schemaVersion: 1,
        app: binding.app,
        installationId: binding.githubInstallationId,
        repositoryId: binding.githubRepositoryId,
        owner: binding.owner,
        repo: binding.repo,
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
          tenantId: binding.tenantId,
          repositoryId: binding.repositoryId,
          app: binding.app,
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
      const rootText =
        'ctr-shared-pr-context-v1\n' +
        JSON.stringify({
          formatVersion: 1,
          binding: {
            tenantId: binding.tenantId,
            runId: admitted.runId,
            snapshotId: admitted.snapshotId,
            repositoryId: binding.repositoryId,
            pullNumber: 7,
            headSha: head,
            app: binding.app,
            installationId: binding.installationId,
            githubAppId: binding.githubAppId,
            githubInstallationId: binding.githubInstallationId,
            githubRepositoryId: binding.githubRepositoryId,
            owner: binding.owner,
            repo: binding.repo,
          },
          captureContentHash: captureHash,
        });
      await createSharedContextArtifactRepository(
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
      ).getOrCreate({ tenantId: binding.tenantId, runId: admitted.runId }, async () => ({
        formatVersion: 1,
        encodedContext: rootText,
        contextHash: hash(rootText),
        byteLength: Buffer.byteLength(rootText),
      }));

      const rootRow = (
        await f.postgres.admin.query(
          `SELECT id,parent_id,content_hash FROM ${f.table('context_snapshots')} WHERE review_run_id=$1`,
          [admitted.runId],
        )
      ).rows[0];
      const rootId = rootRow.id as string;
      const writer = createDerivedContextLineageWriter(f.database);
      const base = {
        tenantId: binding.tenantId,
        runId: admitted.runId,
        headSha: head,
      };

      const identical = {
        ...base,
        parentId: rootId,
        id: randomUUID(),
        encodedBytes: Buffer.from('same derived context'),
      };
      const identicalResults = await Promise.all(
        gatePair([() => writer.write(identical), () => writer.write(identical)]),
      );
      expect(identicalResults).toEqual([
        { id: identical.id, contentHash: hash('same derived context') },
        { id: identical.id, contentHash: hash('same derived context') },
      ]);

      const alternateParent = {
        ...base,
        parentId: rootId,
        id: randomUUID(),
        encodedBytes: Buffer.from('alternate valid parent'),
      };
      await writer.write(alternateParent);
      const conflictId = randomUUID();
      const contenderA = {
        ...base,
        parentId: rootId,
        id: conflictId,
        encodedBytes: Buffer.from('contender A bytes'),
      };
      const contenderB = {
        ...base,
        parentId: alternateParent.id,
        id: conflictId,
        encodedBytes: Buffer.from('contender B bytes'),
      };
      const conflictResults = await Promise.allSettled(
        gatePair([() => writer.write(contenderA), () => writer.write(contenderB)]),
      );
      const winners = conflictResults.flatMap((result, index) =>
        result.status === 'fulfilled' ? [index === 0 ? contenderA : contenderB] : [],
      );
      expect(winners).toHaveLength(1);
      expect(conflictResults.filter((result) => result.status === 'rejected')).toHaveLength(1);

      const count = async () =>
        Number(
          (await f.postgres.admin.query(`SELECT count(*) FROM ${f.table('context_snapshots')}`))
            .rows[0].count,
        );
      const countAfterContention = await count();
      expect(countAfterContention).toBe(4);
      const row = (
        await f.postgres.admin.query(
          `SELECT id,parent_id,content_hash FROM ${f.table('context_snapshots')} WHERE id=$1`,
          [conflictId],
        )
      ).rows[0];
      const winner = winners[0]!;
      expect(row).toEqual({
        id: conflictId,
        parent_id: winner.parentId,
        content_hash: hash(winner.encodedBytes.toString()),
      });

      const reader = createDerivedContextReadbackReader(f.database);
      await expect(
        reader.read({
          ...base,
          id: conflictId,
          expectedParentId: winner.parentId,
          encodedBytes: Buffer.from(winner.encodedBytes),
        }),
      ).resolves.toMatchObject({
        id: conflictId,
        parentId: winner.parentId,
        contentHash: hash(winner.encodedBytes.toString()),
      });
      const loser = winner === contenderA ? contenderB : contenderA;
      await expect(
        reader.read({
          ...base,
          id: conflictId,
          expectedParentId: loser.parentId,
          encodedBytes: Buffer.from(loser.encodedBytes),
        }),
      ).rejects.toThrow('Derived context readback unavailable');
      expect(await count()).toBe(countAfterContention);
      const rootAfter = (
        await f.postgres.admin.query(
          `SELECT id,parent_id,content_hash FROM ${f.table('context_snapshots')} WHERE id=$1`,
          [rootId],
        )
      ).rows[0];
      expect(rootAfter).toEqual(rootRow);
    } finally {
      await f.close();
    }
  }, 60000);
});
