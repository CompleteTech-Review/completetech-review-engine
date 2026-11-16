import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const sql = (name: string) =>
  readFile(fileURLToPath(new URL(`../migrations/${name}`, import.meta.url)), 'utf8');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const head = 'a'.repeat(40),
  base = 'b'.repeat(40);

describe.runIf(enabled)('base configuration binding on PostgreSQL 16', () => {
  it('enforces tenant isolation and verified binding under a restricted role', async () => {
    const f = await startSnapshotAdmissionFixture();
    const role = `config_${randomUUID().replaceAll('-', '')}`;
    try {
      const a = await f.seedBinding(),
        b = await f.seedBinding();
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
      const admin = f.postgres.admin;
      await admin.query(`CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      await admin.query(`GRANT USAGE ON SCHEMA "${f.schema}" TO "${role}"`);
      for (const table of ['repository_config_snapshots', 'review_runs', 'commit_snapshots'])
        await admin.query(
          `GRANT SELECT,INSERT,UPDATE,DELETE,TRUNCATE ON ${f.table(table)} TO "${role}"`,
        );
      // Permit the disposable fixture's FK cascade so retention triggers, rather
      // than a missing privilege or RESTRICT error, must reject this operation.
      await admin.query(`GRANT TRUNCATE ON ALL TABLES IN SCHEMA "${f.schema}" TO "${role}"`);
      const client = await admin.connect();
      async function scoped(tenant: string | null, query: string, values: unknown[] = []) {
        await client.query('BEGIN');
        try {
          await client.query(`SET LOCAL ROLE "${role}"`);
          if (tenant !== null)
            await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
          const result = await client.query(query, values);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }
      try {
        expect(
          (
            await scoped(
              a.tenantId,
              'SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user',
            )
          ).rows,
        ).toEqual([{ rolsuper: false, rolbypassrls: false }]);
        const insert = `INSERT INTO ${f.table('repository_config_snapshots')}
          (tenant_id,repository_id,source_branch,source_sha,document,source_blob_sha,canonical_document,canonical_digest)
          VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8) RETURNING id`;
        const text = '{"schemaVersion":1}';
        const values: unknown[] = [
          a.tenantId,
          a.repositoryId,
          'main',
          base,
          text,
          'd'.repeat(40),
          text,
          hash(text),
        ];
        await expect(
          scoped(null, `SELECT * FROM ${f.table('repository_config_snapshots')}`),
        ).rejects.toMatchObject({ code: '42501' });
        await expect(scoped(b.tenantId, insert, values)).rejects.toMatchObject({ code: '42501' });
        for (const replacement of [
          { index: 5, value: null },
          { index: 7, value: null },
          { index: 7, value: '0'.repeat(64) },
          { index: 4, value: '{}' },
        ]) {
          const invalid = [...values];
          invalid[replacement.index] = replacement.value;
          await expect(scoped(a.tenantId, insert, invalid)).rejects.toMatchObject({
            code: '23514',
          });
        }
        const id = (await scoped(a.tenantId, insert, values)).rows[0]!.id;
        expect(
          (await scoped(b.tenantId, `SELECT id FROM ${f.table('repository_config_snapshots')}`))
            .rows,
        ).toEqual([]);
        expect(
          (
            await scoped(
              b.tenantId,
              `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=$1 WHERE id=$2`,
              [id, receipt.runId],
            )
          ).rowCount,
        ).toBe(0);
        await scoped(
          a.tenantId,
          `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=$1 WHERE id=$2`,
          [id, receipt.runId],
        );
        expect(
          (
            await scoped(
              a.tenantId,
              `SELECT repository_config_snapshot_id FROM ${f.table('review_runs')} WHERE id=$1`,
              [receipt.runId],
            )
          ).rows,
        ).toEqual([{ repository_config_snapshot_id: id }]);
        for (const query of [
          `UPDATE ${f.table('repository_config_snapshots')} SET source_blob_sha='${'e'.repeat(40)}' WHERE id='${id}'`,
          `DELETE FROM ${f.table('repository_config_snapshots')} WHERE id='${id}'`,
          `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=NULL WHERE id='${receipt.runId}'`,
          `DELETE FROM ${f.table('review_runs')} WHERE id='${receipt.runId}'`,
        ])
          await expect(scoped(a.tenantId, query)).rejects.toMatchObject({ code: '23514' });
        await expect(
          scoped(
            a.tenantId,
            `TRUNCATE ${f.table('repository_config_snapshots')}, ${f.table('review_runs')} CASCADE`,
          ),
        ).rejects.toMatchObject({
          code: '23514',
          message: 'configuration retention prohibits truncate',
        });
      } finally {
        client.release();
      }
    } finally {
      await f.close();
    }
  }, 60_000);

  it('binds only verified matching provenance and retains it across mutations and rollback', async () => {
    const f = await startSnapshotAdmissionFixture();
    try {
      const a = await f.seedBinding(),
        b = await f.seedBinding();
      const sameTenant = await f.seedBinding({ tenantId: a.tenantId });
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
      const admin = f.postgres.admin;
      const config = async (
        tenant: string,
        repo: string,
        branch: string,
        sha: string,
        verified = true,
      ) =>
        (
          await admin.query(
            `INSERT INTO ${f.table('repository_config_snapshots')}
          (tenant_id,repository_id,source_branch,source_sha,document,source_blob_sha,canonical_document,canonical_digest)
          VALUES ($1,$2,$3,$4,'{"enabled":true}'::jsonb,$5,$6,$7) RETURNING id`,
            [
              tenant,
              repo,
              branch,
              sha,
              verified ? 'd'.repeat(40) : null,
              verified ? '{"enabled":true}' : null,
              verified ? hash('{"enabled":true}') : null,
            ],
          )
        ).rows[0]!.id;
      const good = await config(a.tenantId, a.repositoryId, 'main', base);
      const wrongBranch = await config(a.tenantId, a.repositoryId, 'other', base);
      const wrongSha = await config(a.tenantId, a.repositoryId, 'main', 'e'.repeat(40));
      const legacy = await config(a.tenantId, a.repositoryId, 'legacy', base, false);
      const otherTenant = await config(b.tenantId, b.repositoryId, 'main', base);
      const otherRepo = await config(sameTenant.tenantId, sameTenant.repositoryId, 'main', base);
      const update = (id: string | null) =>
        admin.query(
          `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=$1 WHERE id=$2`,
          [id, receipt.runId],
        );
      for (const id of [wrongBranch, wrongSha, legacy, otherTenant, otherRepo])
        await expect(update(id)).rejects.toBeTruthy();
      await expect(
        admin.query(
          `INSERT INTO ${f.table('repository_config_snapshots')}
        (tenant_id,repository_id,source_branch,source_sha,document,source_blob_sha,canonical_document,canonical_digest)
        VALUES ($1,$2,'bad',$3,'{}','d','{}',$4)`,
          [a.tenantId, a.repositoryId, base, hash('{}')],
        ),
      ).rejects.toBeTruthy();
      await update(good);
      for (const query of [
        `UPDATE ${f.table('repository_config_snapshots')} SET document='{}' WHERE id='${good}'`,
        `DELETE FROM ${f.table('repository_config_snapshots')} WHERE id='${good}'`,
        `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=NULL WHERE id='${receipt.runId}'`,
        `DELETE FROM ${f.table('review_runs')} WHERE id='${receipt.runId}'`,
        `TRUNCATE ${f.table('review_runs')} CASCADE`,
        `TRUNCATE ${f.table('repository_config_snapshots')} CASCADE`,
      ])
        await expect(admin.query(query)).rejects.toBeTruthy();
      await admin.query(`UPDATE ${f.table('review_runs')} SET status='queued' WHERE id=$1`, [
        receipt.runId,
      ]);
      const down = await sql('0046_base_config_binding.down.sql');
      const client = await f.postgres.worker.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path TO "${f.schema}",pg_catalog`);
        await client.query(`SET LOCAL app.tenant_id = '${b.tenantId}'`);
        await expect(client.query(down)).rejects.toMatchObject({ code: '23514' });
        await client.query('ROLLBACK');
        const flags = await admin.query(
          `SELECT relforcerowsecurity FROM pg_class WHERE oid IN ($1::regclass,$2::regclass)`,
          [f.table('review_runs'), f.table('repository_config_snapshots')],
        );
        expect(flags.rows).toHaveLength(2);
        expect(
          flags.rows.every((r: { relforcerowsecurity: boolean }) => r.relforcerowsecurity),
        ).toBe(true);
      } finally {
        client.release();
      }
    } finally {
      await f.close();
    }
  }, 60_000);

  it('retains legacy rows on rollback and serializes concurrent provenance mutation with binding', async () => {
    const f = await startSnapshotAdmissionFixture();
    try {
      const a = await f.seedBinding();
      const admin = f.postgres.admin;
      const pr = (
        await admin.query(
          `INSERT INTO ${f.table('pull_requests')}
        (tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
        VALUES ($1,$2,7,'legacy','author','main','topic','open') RETURNING id`,
          [a.tenantId, a.repositoryId],
        )
      ).rows[0]!.id;
      const snap = (
        await admin.query(
          `INSERT INTO ${f.table('commit_snapshots')}
        (tenant_id,repository_id,pull_request_id,head_sha,base_sha) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
          [a.tenantId, a.repositoryId, pr, head, base],
        )
      ).rows[0]!.id;
      const run = (
        await admin.query(
          `INSERT INTO ${f.table('review_runs')}
        (tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
          [a.tenantId, a.repositoryId, pr, snap, head],
        )
      ).rows[0]!.id;
      const cfg = (
        await admin.query(
          `INSERT INTO ${f.table('repository_config_snapshots')}
        (tenant_id,repository_id,source_branch,source_sha,document) VALUES ($1,$2,'main',$3,'{}') RETURNING id`,
          [a.tenantId, a.repositoryId, base],
        )
      ).rows[0]!.id;
      const probe = await f.postgres.admin.connect();
      await probe.query('BEGIN');
      const verified = (
        await probe.query(
          `INSERT INTO ${f.table('repository_config_snapshots')}
        (tenant_id,repository_id,source_branch,source_sha,document,source_blob_sha,canonical_document,canonical_digest)
        VALUES ($1,$2,'verified',$3,'{}',$4,'{}',$5) RETURNING id`,
          [a.tenantId, a.repositoryId, base, 'd'.repeat(40), hash('{}')],
        )
      ).rows[0]!.id;
      await expect(
        probe.query(
          `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=$1 WHERE id=$2`,
          [verified, run],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await probe.query('ROLLBACK');
      probe.release();
      const c1 = await f.postgres.admin.connect(),
        c2 = await f.postgres.admin.connect();
      try {
        await c1.query('BEGIN');
        await c1.query(
          `UPDATE ${f.table('repository_config_snapshots')} SET source_branch='changed' WHERE id=$1`,
          [cfg],
        );
        await c2.query('BEGIN');
        await c2.query("SET LOCAL lock_timeout = '200ms'");
        await expect(
          c2.query(
            `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=$1 WHERE id=$2`,
            [cfg, run],
          ),
        ).rejects.toMatchObject({ code: '55P03' });
        await c2.query('ROLLBACK');
        await c1.query('COMMIT');
        await expect(
          admin.query(
            `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=$1 WHERE id=$2`,
            [cfg, run],
          ),
        ).rejects.toMatchObject({ code: '23514' });
        await c1.query('BEGIN');
        await c1.query(`SET LOCAL search_path TO "${f.schema}",pg_catalog`);
        await c1.query(await sql('0046_base_config_binding.down.sql'));
        await c1.query(await sql('0046_base_config_binding.sql'));
        await c1.query('COMMIT');
        const rows = await admin.query(
          `SELECT canonical_document FROM ${f.table('repository_config_snapshots')} WHERE id=$1`,
          [cfg],
        );
        expect(rows.rows).toEqual([{ canonical_document: null }]);
      } finally {
        c1.release();
        c2.release();
      }
    } finally {
      await f.close();
    }
  }, 60_000);
});
