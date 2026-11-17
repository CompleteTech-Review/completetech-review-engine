import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openChangeAreaStore } from '../src/change-area-store.js';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const blob = (content: string) => {
  const bytes = Buffer.from(content, 'utf8');
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
};
const head = 'a'.repeat(40);

function file(filename: string, content: string, previousFilename?: string) {
  const lines = content.split('\n').length;
  return {
    filename,
    status: previousFilename === undefined ? 'modified' : 'renamed',
    sha: blob(content),
    ...(previousFilename === undefined ? {} : { previousFilename }),
    additions: lines,
    deletions: 0,
    changes: lines,
    content,
  };
}

describe.runIf(enabled)('changed-area classification on PostgreSQL 16', () => {
  it('records one immutable, tenant-scoped classification on the admitted run', async () => {
    const f = await startSnapshotAdmissionFixture();
    try {
      const a = await f.seedBinding(),
        b = await f.seedBinding();
      await f.postgres.admin.query(
        `GRANT SELECT, INSERT ON ${f.table('review_run_change_areas')} TO snapshot_admission_service`,
      );
      const capture = {
        schemaVersion: 1,
        app: 'review' as const,
        installationId: a.githubInstallationId,
        repositoryId: a.githubRepositoryId,
        owner: a.owner,
        repo: a.repo,
        pullNumber: 9,
        headSha: head,
        baseSha: 'b'.repeat(40),
        mergeBaseSha: 'c'.repeat(40),
        files: [
          file('docs/guide.md', '# guide'),
          file('migrations/0001.sql', 'select 1;'),
          file('src/session.ts', 'export {};', 'src/auth/session.ts'),
        ],
        diff: 'diff\n',
      };
      const admitted = await openCommitSnapshotStore(f.database).admit(
        {
          tenantId: a.tenantId,
          repositoryId: a.repositoryId,
          app: 'review',
          pullNumber: 9,
          expectedHeadSha: head,
        },
        async () => ({
          snapshot: { ...capture, contentHash: hash(JSON.stringify(capture)) },
          pullRequest: {
            title: 'Fixture',
            authorLogin: 'author',
            baseRef: 'main',
            headRef: 'topic',
            state: 'open',
          },
        }),
      );
      const store = openChangeAreaStore(f.database);
      const request = { tenantId: a.tenantId, runId: admitted.runId, expectedHeadSha: head };

      const first = await store.record(request);
      expect(first.replayed).toBe(false);
      expect(first.classification.files).toEqual([
        { path: 'docs/guide.md', areas: ['documentation'] },
        { path: 'migrations/0001.sql', areas: ['database'] },
        { path: 'src/auth/session.ts', areas: ['auth-security', 'source'] },
        { path: 'src/session.ts', areas: ['auth-security', 'source'] },
      ]);
      expect(await store.record(request)).toEqual({ ...first, replayed: true });
      expect(await store.read(request)).toEqual({ ...first, replayed: true });

      // Another tenant can neither see the run nor its classification.
      const foreign = { ...request, tenantId: b.tenantId };
      await expect(store.record(foreign)).rejects.toMatchObject({ reason: 'missing_run' });
      expect(await store.read(foreign)).toBeUndefined();

      const admin = f.postgres.admin;
      const row = await admin.query(
        `SELECT taxonomy_version,classification_digest FROM ${f.table('review_run_change_areas')}
         WHERE review_run_id=$1`,
        [admitted.runId],
      );
      expect(row.rows).toEqual([
        { taxonomy_version: 'ctr-areas-v1', classification_digest: first.classificationDigest },
      ]);
      await expect(
        admin.query(
          `UPDATE ${f.table('review_run_change_areas')} SET classification_digest=$1 WHERE review_run_id=$2`,
          ['0'.repeat(64), admitted.runId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        admin.query(`DELETE FROM ${f.table('review_run_change_areas')} WHERE review_run_id=$1`, [
          admitted.runId,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
      // The stored taxonomy version must agree with the document.
      await expect(
        admin.query(
          `INSERT INTO ${f.table('review_run_change_areas')}
           (tenant_id,review_run_id,head_sha,taxonomy_version,classification,classification_digest)
           VALUES ($1,$2,$3,'ctr-areas-v2',$4::jsonb,$5)`,
          [
            a.tenantId,
            admitted.runId,
            head,
            '{"taxonomyVersion":"ctr-areas-v1","files":[],"areas":[]}',
            '0'.repeat(64),
          ],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    } finally {
      await f.close();
    }
  }, 120_000);
});
