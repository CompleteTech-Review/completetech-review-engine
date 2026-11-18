import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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
const migration = (name: string) =>
  readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');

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
  it('refuses to classify a mutable legacy snapshot without retained capture provenance', async () => {
    const f = await startSnapshotAdmissionFixture();
    try {
      const binding = await f.seedBinding();
      const pr = (
        await f.postgres.admin.query(
          `INSERT INTO ${f.table('pull_requests')}
           (tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
           VALUES($1,$2,7,'legacy','author','main','topic','open') RETURNING id`,
          [binding.tenantId, binding.repositoryId],
        )
      ).rows[0]!.id;
      const snapshot = (
        await f.postgres.admin.query(
          `INSERT INTO ${f.table('commit_snapshots')}
           (tenant_id,repository_id,pull_request_id,head_sha,files)
           VALUES($1,$2,$3,$4,$5::jsonb) RETURNING id`,
          [
            binding.tenantId,
            binding.repositoryId,
            pr,
            head,
            JSON.stringify([{ filename: 'src/a.ts' }]),
          ],
        )
      ).rows[0]!.id;
      const run = (
        await f.postgres.admin.query(
          `INSERT INTO ${f.table('review_runs')}
           (tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha)
           VALUES($1,$2,$3,$4,$5) RETURNING id`,
          [binding.tenantId, binding.repositoryId, pr, snapshot, head],
        )
      ).rows[0]!.id;
      const store = openChangeAreaStore(f.database);
      const request = { tenantId: binding.tenantId, runId: run, expectedHeadSha: head };
      await expect(store.record(request)).rejects.toMatchObject({ reason: 'invalid_snapshot' });
      expect(await store.read(request)).toBeUndefined();
      // The source is still mutable legacy fixture data; refusing classification
      // prevents attaching immutable routing evidence to these changing paths.
      await f.postgres.admin.query(
        `UPDATE ${f.table('commit_snapshots')} SET files=$1::jsonb WHERE id=$2`,
        [JSON.stringify([{ filename: 'docs/b.md' }]), snapshot],
      );
      await expect(store.record(request)).rejects.toMatchObject({ reason: 'invalid_snapshot' });
      expect(
        (
          await f.postgres.admin.query(
            `SELECT count(*)::int AS n FROM ${f.table('review_run_change_areas')}`,
          )
        ).rows[0]?.n,
      ).toBe(0);
    } finally {
      await f.close();
    }
  }, 120_000);

  it('allows the actual non-bypass table owner to roll back an empty classification table', async () => {
    const f = await startSnapshotAdmissionFixture();
    try {
      const owner = await f.postgres.worker.connect();
      try {
        await owner.query('BEGIN');
        await owner.query(`SET LOCAL search_path TO "${f.schema}",pg_catalog`);
        const authority = await owner.query(
          `SELECT r.rolsuper,r.rolbypassrls,c.relowner=r.oid AS owns
           FROM pg_roles r JOIN pg_class c ON c.oid=$1::regclass WHERE r.rolname=current_user`,
          [f.table('review_run_change_areas')],
        );
        expect(authority.rows).toEqual([{ rolsuper: false, rolbypassrls: false, owns: true }]);
        await owner.query(await migration('0047_review_run_change_areas.down.sql'));
        expect(
          (
            await owner.query('SELECT to_regclass($1) AS object', [
              f.table('review_run_change_areas'),
            ])
          ).rows[0]?.object,
        ).toBeNull();
        await owner.query(await migration('0047_review_run_change_areas.sql'));
        await owner.query('COMMIT');
      } finally {
        await owner.query('ROLLBACK');
        owner.release();
      }
      expect(
        (
          await f.postgres.admin.query(
            `SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass`,
            [f.table('review_run_change_areas')],
          )
        ).rows,
      ).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    } finally {
      await f.close();
    }
  }, 120_000);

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

      // The migration owner sees no classification in tenant B, but rollback
      // must still retain A's history. The guard must inspect beyond FORCE RLS.
      const owner = await f.postgres.worker.connect();
      try {
        await owner.query('BEGIN');
        await owner.query(`SET LOCAL search_path TO "${f.schema}",pg_catalog`);
        await owner.query("SELECT set_config('app.tenant_id',$1,true)", [b.tenantId]);
        const authority = await owner.query(
          `SELECT r.rolsuper,r.rolbypassrls,c.relowner=r.oid AS owns
           FROM pg_roles r JOIN pg_class c ON c.oid=$1::regclass WHERE r.rolname=current_user`,
          [f.table('review_run_change_areas')],
        );
        expect(authority.rows).toEqual([{ rolsuper: false, rolbypassrls: false, owns: true }]);
        expect((await owner.query('SELECT * FROM review_run_change_areas')).rows).toEqual([]);
        await expect(
          owner.query(await migration('0047_review_run_change_areas.down.sql')),
        ).rejects.toMatchObject({
          code: '23514',
          message: 'cannot discard retained review run change areas',
        });
        await owner.query('ROLLBACK');
      } finally {
        await owner.query('ROLLBACK');
        owner.release();
      }
      expect(
        (
          await admin.query(
            `SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass`,
            [f.table('review_run_change_areas')],
          )
        ).rows,
      ).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
      expect(await store.read(request)).toEqual({ ...first, replayed: true });
      expect(
        (await admin.query(`SELECT count(*)::int AS n FROM ${f.table('review_run_change_areas')}`))
          .rows[0]?.n,
      ).toBe(1);
    } finally {
      await f.close();
    }
  }, 120_000);
});
