import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { QueryResultRow } from 'pg';
import type { TenantDatabase } from '../src/tenant-database.js';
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

type Fixture = Awaited<ReturnType<typeof startSnapshotAdmissionFixture>>;
type Binding = Awaited<ReturnType<Fixture['seedBinding']>>;

async function admitVerified(f: Fixture, binding: Binding, pullNumber: number, filename: string) {
  const capture = {
    schemaVersion: 1,
    app: binding.app,
    installationId: binding.githubInstallationId,
    repositoryId: binding.githubRepositoryId,
    owner: binding.owner,
    repo: binding.repo,
    pullNumber,
    headSha: head,
    baseSha: 'b'.repeat(40),
    mergeBaseSha: 'c'.repeat(40),
    files: [file(filename, 'export {};')],
    diff: 'diff\n',
  };
  return openCommitSnapshotStore(f.database).admit(
    {
      tenantId: binding.tenantId,
      repositoryId: binding.repositoryId,
      app: binding.app,
      pullNumber,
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
}

describe.runIf(enabled)('changed-area classification on PostgreSQL 16', () => {
  it.each(['retained classification', 'source selection race'] as const)(
    'binds the exact snapshot against run rebinding: %s',
    async (scenario) => {
      const f = await startSnapshotAdmissionFixture();
      try {
        const binding = await f.seedBinding();
        const source = await admitVerified(f, binding, 11, 'src/auth/a.ts');
        const replacement = await admitVerified(f, binding, 12, 'docs/b.md');
        const request = { tenantId: binding.tenantId, runId: source.runId, expectedHeadSha: head };
        const store = openChangeAreaStore(f.database);
        const before = (
          await f.postgres.admin.query(
            `SELECT repository_config_snapshot_id,
           EXISTS(SELECT 1 FROM ${f.table('review_workflow_handoffs')} h WHERE h.run_id=r.id) AS handed_off
           FROM ${f.table('review_runs')} r WHERE r.id=$1`,
            [source.runId],
          )
        ).rows;
        expect(before).toEqual([{ repository_config_snapshot_id: null, handed_off: false }]);
        let rebindError: unknown;
        const rebind = () =>
          f.database.transaction(binding.tenantId, async (queries) => {
            try {
              return await queries.query(
                `UPDATE review_runs SET commit_snapshot_id=$1,
               pull_request_id=(SELECT pull_request_id FROM commit_snapshots WHERE id=$1 AND tenant_id=$3)
               WHERE id=$2 AND tenant_id=$3`,
                [replacement.snapshotId, source.runId, binding.tenantId],
              );
            } catch (error) {
              rebindError = error;
              throw error;
            }
          });
        if (scenario === 'retained classification') {
          const first = await store.record(request);
          await expect(rebind()).rejects.toMatchObject({ reason: 'unavailable' });
          expect(rebindError).toMatchObject({ code: '23503' });
          expect(await store.read(request)).toEqual({ ...first, replayed: true });
          expect(
            (
              await f.postgres.admin.query(
                `SELECT snapshot_id FROM ${f.table('review_run_change_areas')} WHERE review_run_id=$1`,
                [source.runId],
              )
            ).rows,
          ).toEqual([{ snapshot_id: source.snapshotId }]);
        } else {
          let selected!: () => void;
          let release!: () => void;
          const selection = new Promise<void>((resolve) => {
            selected = resolve;
          });
          const released = new Promise<void>((resolve) => {
            release = resolve;
          });
          let insertError: unknown;
          // Only pause the response of an actual SELECT. INSERT and the FK check
          // still execute against PostgreSQL under the checked runtime role.
          const paused: TenantDatabase = {
            transaction(tenant, operation, signal) {
              return f.database.transaction(
                tenant,
                (queries) =>
                  operation({
                    async query<R extends QueryResultRow>(sql: string, values?: unknown[]) {
                      try {
                        const result = await queries.query<R>(sql, values);
                        if (sql.includes('FROM review_runs r')) {
                          selected();
                          await released;
                        }
                        return result;
                      } catch (error) {
                        if (sql.includes('INSERT INTO review_run_change_areas'))
                          insertError = error;
                        throw error;
                      }
                    },
                  }),
                signal,
              );
            },
            close: () => f.database.close(),
          };
          const pending = openChangeAreaStore(paused)
            .record(request)
            .then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            );
          try {
            await Promise.race([
              selection,
              pending.then(() => {
                throw new Error('Classification settled before the source-selection barrier');
              }),
            ]);
            expect((await rebind()).rowCount).toBe(1);
          } finally {
            release();
            await pending;
          }
          expect(await pending).toMatchObject({ error: { reason: 'unavailable' } });
          expect(insertError).toMatchObject({ code: '23503' });
          expect(await store.read(request)).toBeUndefined();
          expect(
            (
              await f.postgres.admin.query(
                `SELECT count(*)::int AS n FROM ${f.table('review_run_change_areas')} WHERE review_run_id=$1`,
                [source.runId],
              )
            ).rows,
          ).toEqual([{ n: 0 }]);
        }
        expect(
          (
            await f.postgres.admin.query(
              `SELECT commit_snapshot_id FROM ${f.table('review_runs')} WHERE id=$1`,
              [source.runId],
            )
          ).rows,
        ).toEqual([
          {
            commit_snapshot_id:
              scenario === 'retained classification' ? source.snapshotId : replacement.snapshotId,
          },
        ]);
      } finally {
        await f.close();
      }
    },
    120_000,
  );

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
        `SELECT snapshot_id,taxonomy_version,classification_digest FROM ${f.table('review_run_change_areas')}
         WHERE review_run_id=$1`,
        [admitted.runId],
      );
      expect(row.rows).toEqual([
        {
          snapshot_id: admitted.snapshotId,
          taxonomy_version: 'ctr-areas-v1',
          classification_digest: first.classificationDigest,
        },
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
           (tenant_id,review_run_id,head_sha,taxonomy_version,classification,classification_digest,snapshot_id)
           VALUES ($1,$2,$3,'ctr-areas-v2',$4::jsonb,$5,$6)`,
          [
            a.tenantId,
            admitted.runId,
            head,
            '{"taxonomyVersion":"ctr-areas-v1","files":[],"areas":[]}',
            '0'.repeat(64),
            admitted.snapshotId,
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
