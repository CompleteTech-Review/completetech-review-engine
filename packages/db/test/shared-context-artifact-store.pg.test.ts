import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import {
  createSharedContextArtifactRepository,
  type SharedContextEnvelope,
} from '../src/shared-context-artifact-store.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const head = 'a'.repeat(40);

describe.runIf(enabled)('encrypted shared context repository', () => {
  it('serializes concurrent creators, retains ciphertext and retries after failure', async () => {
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
        JSON.stringify({
          formatVersion: 1,
          binding,
          captureContentHash: captureHash,
          secret: 'synthetic-sensitive-source',
        });
      const artifact = {
        formatVersion: 1 as const,
        encodedContext: text,
        contextHash: hash(text),
        byteLength: Buffer.byteLength(text),
      };
      const key = randomBytes(32);
      const codec: SharedContextEnvelope = {
        async seal(plain, context) {
          const iv = randomBytes(12);
          const c = createCipheriv('aes-256-gcm', key, iv);
          c.setAAD(Buffer.from(JSON.stringify(context)));
          return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
        },
        async open(raw, context) {
          const bytes = Buffer.from(raw);
          const d = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
          d.setAAD(Buffer.from(JSON.stringify(context)));
          d.setAuthTag(bytes.subarray(-16));
          return Buffer.concat([d.update(bytes.subarray(12, -16)), d.final()]);
        },
      };
      const repo = createSharedContextArtifactRepository(
        f.database,
        codec,
        '2099-01-01T00:00:00.000Z',
      );
      const runKey = { tenantId: b.tenantId, runId: admitted.runId };
      const failure = new Error('source unavailable');
      await expect(
        repo.getOrCreate(runKey, async () => {
          throw failure;
        }),
      ).rejects.toBe(failure);
      const create = vi.fn(async () => artifact);
      expect(
        await Promise.all([repo.getOrCreate(runKey, create), repo.getOrCreate(runKey, create)]),
      ).toEqual([artifact, artifact]);
      expect(create).toHaveBeenCalledTimes(1);
      const row = await f.postgres.admin.query(
        `SELECT ciphertext,content_hash FROM ${f.table('shared_context_artifacts')}`,
      );
      expect(row.rows).toHaveLength(1);
      expect(
        Buffer.from(row.rows[0].ciphertext).includes(Buffer.from('synthetic-sensitive-source')),
      ).toBe(false);
      expect(row.rows[0].content_hash).toBe(artifact.contextHash);
      await expect(
        repo.getOrCreate(runKey, async () => {
          throw new Error('unexpected');
        }),
      ).resolves.toEqual(artifact);
      await expect(
        f.database.transaction(b.tenantId, (q) =>
          q.query('UPDATE shared_context_artifacts SET ciphertext=$1 WHERE review_run_id=$2', [
            Buffer.from('bad'),
            admitted.runId,
          ]),
        ),
      ).rejects.toThrow();
      const wrongKey = createSharedContextArtifactRepository(
        f.database,
        {
          seal: codec.seal,
          async open() {
            throw new Error('authentication failed');
          },
        },
        '2099-01-01T00:00:00.000Z',
      );
      await expect(wrongKey.getOrCreate(runKey, async () => artifact)).rejects.toThrow(
        'Shared context store unavailable',
      );
      // Expiry denies reads at the exact cutoff, without recreating or removing
      // the retained ciphertext. Restore the clock even if an assertion fails.
      const expiresAt = Date.parse('2099-01-01T00:00:00.000Z');
      const clock = vi.spyOn(Date, 'now');
      const recreate = vi.fn(async () => artifact);
      try {
        clock.mockReturnValue(expiresAt - 1);
        await expect(repo.getOrCreate(runKey, recreate)).resolves.toEqual(artifact);
        clock.mockReturnValue(expiresAt);
        await expect(repo.getOrCreate(runKey, recreate)).rejects.toThrow(
          'Shared context store unavailable',
        );
        clock.mockReturnValue(expiresAt + 1);
        await expect(repo.getOrCreate(runKey, recreate)).rejects.toThrow(
          'Shared context store unavailable',
        );
        expect(recreate).not.toHaveBeenCalled();
      } finally {
        clock.mockRestore();
      }

      // The artifact pins its snapshot, which pins the run. Ledger references
      // must also be inventoried even though their FK action is CASCADE.
      const edges = await f.postgres.admin.query<{ child: string; parent: string; action: string }>(
        `SELECT child.relname AS child, parent.relname AS parent, c.confdeltype AS action
         FROM pg_constraint c
         JOIN pg_class child ON child.oid=c.conrelid
         JOIN pg_class parent ON parent.oid=c.confrelid
         WHERE c.contype='f' AND child.relnamespace=$1::regnamespace
           AND ((child.relname='shared_context_artifacts' AND parent.relname='context_snapshots')
             OR (child.relname='context_snapshots' AND parent.relname='review_runs')
             OR (child.relname IN ('usage_reservations','usage_events') AND parent.relname='review_runs'))
         ORDER BY child.relname`,
        [f.schema],
      );
      expect(edges.rows).toEqual([
        { child: 'context_snapshots', parent: 'review_runs', action: 'r' },
        { child: 'shared_context_artifacts', parent: 'context_snapshots', action: 'r' },
        { child: 'usage_events', parent: 'review_runs', action: 'c' },
        { child: 'usage_reservations', parent: 'review_runs', action: 'c' },
      ]);
      for (const statement of [
        `UPDATE ${f.table('shared_context_artifacts')} SET ciphertext=ciphertext`,
        `DELETE FROM ${f.table('shared_context_artifacts')}`,
        `TRUNCATE ${f.table('shared_context_artifacts')}`,
      ]) {
        await expect(f.postgres.admin.query(statement)).rejects.toMatchObject({
          code: '23514',
          message: 'review lineage is immutable',
        });
      }
      const retained = await f.postgres.admin.query(
        `SELECT ciphertext,content_hash FROM ${f.table('shared_context_artifacts')}`,
      );
      expect(retained.rows).toEqual(row.rows);
      const down = await readFile(
        new URL('../migrations/0057_shared_context_artifacts.down.sql', import.meta.url),
        'utf8',
      );
      const owner = await f.postgres.worker.connect();
      try {
        await owner.query('BEGIN');
        await owner.query(`SET LOCAL search_path TO "${f.schema}", public`);
        await expect(owner.query(down)).rejects.toThrow(
          'shared context artifacts must be deliberately removed',
        );
        await owner.query('ROLLBACK');
      } finally {
        owner.release();
      }
      expect(
        (
          await f.postgres.admin.query(
            `SELECT relforcerowsecurity FROM pg_class WHERE oid=$1::regclass`,
            [f.table('shared_context_artifacts')],
          )
        ).rows[0].relforcerowsecurity,
      ).toBe(true);
      await expect(
        repo.getOrCreate(
          { tenantId: (await f.seedBinding()).tenantId, runId: admitted.runId },
          async () => artifact,
        ),
      ).rejects.toThrow();
    } finally {
      await f.close();
    }
  }, 60000);
});
