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

/** Synthetic capture: its base ref is recorded beside, not inside, the hashed document. */
async function seedBaseConfigBinding(
  f: Awaited<ReturnType<typeof startSnapshotAdmissionFixture>>,
  captureBaseRef: string | null = 'main',
  options: { createUnboundRun?: boolean } = {},
) {
  const binding = await f.seedBinding();
  const admin = f.postgres.admin;
  const pr = (
    await admin.query(
      `INSERT INTO ${f.table('pull_requests')}
       (tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
       VALUES ($1,$2,7,'Fixture','author','main','topic','open') RETURNING id`,
      [binding.tenantId, binding.repositoryId],
    )
  ).rows[0]!.id;
  const capture = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: binding.githubInstallationId,
    repositoryId: binding.githubRepositoryId,
    owner: binding.owner,
    repo: binding.repo,
    pullNumber: 7,
    headSha: head,
    baseSha: base,
    mergeBaseSha: 'c'.repeat(40),
    files: [],
    diff: 'diff\n',
  });
  const snapshot = (
    await admin.query(
      `INSERT INTO ${f.table('commit_snapshots')}
       (tenant_id,repository_id,pull_request_id,head_sha,base_sha,diff,files,
        capture_document,capture_content_hash,capture_app_namespace,capture_installation_id,
        capture_github_app_id,merge_base_sha,capture_base_ref)
       VALUES ($1,$2,$3,$4,$5,$6,'[]',$7,$8,'review',$9,$10,$11,$12) RETURNING id`,
      [
        binding.tenantId,
        binding.repositoryId,
        pr,
        head,
        base,
        'diff\n',
        capture,
        hash(capture),
        binding.installationId,
        binding.githubAppId,
        'c'.repeat(40),
        captureBaseRef,
      ],
    )
  ).rows[0]!.id;
  const config = (
    await admin.query(
      `INSERT INTO ${f.table('repository_config_snapshots')}
       (tenant_id,repository_id,source_branch,source_sha,document,source_blob_sha,canonical_document,canonical_digest)
       VALUES ($1,$2,'main',$3,'{}',$4,'{}',$5) RETURNING id`,
      [binding.tenantId, binding.repositoryId, base, 'd'.repeat(40), hash('{}')],
    )
  ).rows[0]!.id;
  const runValues = [binding.tenantId, binding.repositoryId, pr, snapshot, head];
  const insertRun = `INSERT INTO ${f.table('review_runs')}
    (tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha,repository_config_snapshot_id)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,repository_config_snapshot_id`;
  const run =
    options.createUnboundRun === false
      ? undefined
      : (await admin.query(insertRun, [...runValues, null])).rows[0]!.id;
  return { binding, snapshot, config, capture, run, runValues, insertRun };
}

describe.runIf(enabled)('base configuration binding on PostgreSQL 16', () => {
  it('enforces tenant isolation and recorded binding under a restricted role', async () => {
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
        ).rejects.toMatchObject({
          code: '42501',
          message: 'a valid tenant context is required',
        });
        await expect(scoped(b.tenantId, insert, values)).rejects.toMatchObject({
          code: '42501',
          message:
            'new row violates row-level security policy for table "repository_config_snapshots"',
        });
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
            message:
              'new row for relation "repository_config_snapshots" violates check constraint "repository_config_verified_shape"',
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
        for (const [query, message] of [
          [
            `UPDATE ${f.table('repository_config_snapshots')} SET source_blob_sha='${'e'.repeat(40)}' WHERE id='${id}'`,
            'verified configuration provenance is immutable',
          ],
          [
            `DELETE FROM ${f.table('repository_config_snapshots')} WHERE id='${id}'`,
            'verified configuration provenance is retained',
          ],
          [
            `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=NULL WHERE id='${receipt.runId}'`,
            'bound review run identity is immutable',
          ],
          [
            `DELETE FROM ${f.table('review_runs')} WHERE id='${receipt.runId}'`,
            'bound review run is retained',
          ],
        ])
          await expect(scoped(a.tenantId, query!)).rejects.toMatchObject({
            code: '23514',
            message,
          });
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

  it('binds matching recorded provenance and retains it across mutations and rollback', async () => {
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
      for (const id of [wrongBranch, wrongSha])
        await expect(update(id)).rejects.toMatchObject({
          code: '23514',
          message: 'verified capture base does not match configuration',
        });
      for (const id of [legacy, otherTenant, otherRepo])
        await expect(update(id)).rejects.toMatchObject({
          code: '23514',
          message: 'verified configuration unavailable',
        });
      await expect(
        admin.query(
          `INSERT INTO ${f.table('repository_config_snapshots')}
        (tenant_id,repository_id,source_branch,source_sha,document,source_blob_sha,canonical_document,canonical_digest)
        VALUES ($1,$2,'bad',$3,'{}','d','{}',$4)`,
          [a.tenantId, a.repositoryId, base, hash('{}')],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        message:
          'new row for relation "repository_config_snapshots" violates check constraint "repository_config_verified_shape"',
      });
      await expect(
        admin.query(
          `INSERT INTO ${f.table('repository_config_snapshots')}
          (tenant_id,repository_id,source_branch,source_sha,document,source_blob_sha,canonical_document,canonical_digest)
          VALUES ($1,$2,'malformed',$3,'{}',$4,$5,$6)`,
          [a.tenantId, a.repositoryId, base, 'd'.repeat(40), '{', hash('{')],
        ),
      ).rejects.toMatchObject({ code: '22P02', message: 'invalid input syntax for type json' });
      await update(good);
      for (const [query, message] of [
        [
          `UPDATE ${f.table('repository_config_snapshots')} SET document='{}' WHERE id='${good}'`,
          'verified configuration provenance is immutable',
        ],
        [
          `DELETE FROM ${f.table('repository_config_snapshots')} WHERE id='${good}'`,
          'verified configuration provenance is retained',
        ],
        [
          `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=NULL WHERE id='${receipt.runId}'`,
          'bound review run identity is immutable',
        ],
        [
          `DELETE FROM ${f.table('review_runs')} WHERE id='${receipt.runId}'`,
          'bound review run is retained',
        ],
        [
          `TRUNCATE ${f.table('review_runs')} CASCADE`,
          'configuration retention prohibits truncate',
        ],
        [
          `TRUNCATE ${f.table('repository_config_snapshots')} CASCADE`,
          'configuration retention prohibits truncate',
        ],
      ])
        await expect(admin.query(query!)).rejects.toMatchObject({ code: '23514', message });
      await admin.query(`UPDATE ${f.table('review_runs')} SET status='queued' WHERE id=$1`, [
        receipt.runId,
      ]);
      const down = await sql('0046_base_config_binding.down.sql');
      const client = await f.postgres.worker.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path TO "${f.schema}",pg_catalog`);
        await client.query(`SET LOCAL app.tenant_id = '${b.tenantId}'`);
        await expect(client.query(down)).rejects.toMatchObject({
          code: '23514',
          message: 'cannot discard retained configuration provenance or binding',
        });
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

  it('checks bindings supplied on INSERT and freezes every bound run identity field', async () => {
    const f = await startSnapshotAdmissionFixture();
    try {
      // A snapshot/head has one derived processing key. Leave it unused so this
      // test's positive INSERT exercises initial binding, not duplicate admission.
      const { binding, config, runValues, insertRun } = await seedBaseConfigBinding(f, 'main', {
        createUnboundRun: false,
      });
      const admin = f.postgres.admin;
      const wrongBranch = (
        await admin.query(
          `INSERT INTO ${f.table('repository_config_snapshots')}
           (tenant_id,repository_id,source_branch,source_sha,document,source_blob_sha,canonical_document,canonical_digest)
           VALUES ($1,$2,'other',$3,'{}',$4,'{}',$5) RETURNING id`,
          [binding.tenantId, binding.repositoryId, base, 'd'.repeat(40), hash('{}')],
        )
      ).rows[0]!.id;
      await expect(admin.query(insertRun, [...runValues, wrongBranch])).rejects.toMatchObject({
        code: '23514',
        message: 'verified capture base does not match configuration',
      });
      await expect(admin.query(insertRun, [...runValues, randomUUID()])).rejects.toMatchObject({
        code: '23514',
        message: 'verified configuration unavailable',
      });
      // With no binding, the original capture FK remains a distinct, precise boundary.
      const missingCapture = [...runValues];
      missingCapture[3] = randomUUID();
      await expect(admin.query(insertRun, [...missingCapture, null])).rejects.toMatchObject({
        code: '23503',
        message: expect.stringMatching(
          /^insert or update on table "review_runs" violates foreign key constraint "/,
        ),
      });
      const bound = (await admin.query(insertRun, [...runValues, config])).rows[0]!;
      expect(bound.repository_config_snapshot_id).toBe(config);
      for (const [column, value] of [
        ['commit_snapshot_id', randomUUID()],
        ['head_sha', 'e'.repeat(40)],
        ['tenant_id', randomUUID()],
        ['repository_id', randomUUID()],
        ['pull_request_id', randomUUID()],
        ['id', randomUUID()],
        ['repository_config_snapshot_id', wrongBranch],
      ]) {
        await expect(
          admin.query(`UPDATE ${f.table('review_runs')} SET ${column}=$1 WHERE id=$2`, [
            value,
            bound.id,
          ]),
        ).rejects.toMatchObject({
          code: '23514',
          message: 'bound review run identity is immutable',
        });
      }
      expect(
        (
          await admin.query(
            `SELECT tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha,repository_config_snapshot_id
         FROM ${f.table('review_runs')} WHERE id=$1`,
            [bound.id],
          )
        ).rows,
      ).toEqual([
        {
          tenant_id: runValues[0],
          repository_id: runValues[1],
          pull_request_id: runValues[2],
          commit_snapshot_id: runValues[3],
          head_sha: head,
          repository_config_snapshot_id: config,
        },
      ]);
    } finally {
      await f.close();
    }
  }, 60_000);

  it('rejects a hash-checked capture without its separately recorded base ref', async () => {
    const f = await startSnapshotAdmissionFixture();
    try {
      const { snapshot, config, capture, run, runValues, insertRun } = await seedBaseConfigBinding(
        f,
        null,
      );
      const admin = f.postgres.admin;
      expect(
        (
          await admin.query(
            `SELECT capture_document,capture_content_hash,capture_base_ref FROM ${f.table('commit_snapshots')} WHERE id=$1`,
            [snapshot],
          )
        ).rows,
      ).toEqual([
        { capture_document: capture, capture_content_hash: hash(capture), capture_base_ref: null },
      ]);
      await expect(
        admin.query(
          `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=$1 WHERE id=$2`,
          [config, run],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        message: 'verified capture base does not match configuration',
      });
      await expect(admin.query(insertRun, [...runValues, config])).rejects.toMatchObject({
        code: '23514',
        message: 'verified capture base does not match configuration',
      });
      expect(
        (
          await admin.query(
            `SELECT repository_config_snapshot_id FROM ${f.table('review_runs')} WHERE id=$1`,
            [run],
          )
        ).rows,
      ).toEqual([{ repository_config_snapshot_id: null }]);
    } finally {
      await f.close();
    }
  }, 60_000);

  it('binds with SELECT columns and only UPDATE(id) for each FOR SHARE row lock', async () => {
    const f = await startSnapshotAdmissionFixture();
    const role = `base_config_${randomUUID().replaceAll('-', '')}`;
    try {
      const { binding, config, run } = await seedBaseConfigBinding(f);
      const admin = f.postgres.admin;
      await admin.query(`CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      await admin.query(`GRANT USAGE ON SCHEMA "${f.schema}" TO "${role}"`);
      await admin.query(
        `GRANT SELECT (id), UPDATE (repository_config_snapshot_id) ON ${f.table('review_runs')} TO "${role}"`,
      );
      await admin.query(
        `GRANT SELECT (id,repository_id,tenant_id,source_branch,source_sha,canonical_document) ON ${f.table('repository_config_snapshots')} TO "${role}"`,
      );
      await admin.query(
        `GRANT SELECT (id,repository_id,tenant_id,pull_request_id,head_sha,base_sha,capture_base_ref,capture_document) ON ${f.table('commit_snapshots')} TO "${role}"`,
      );
      const client = await admin.connect();
      async function bind() {
        await client.query('BEGIN');
        try {
          await client.query(`SET LOCAL ROLE "${role}"`);
          await client.query("SELECT set_config('app.tenant_id',$1,true)", [binding.tenantId]);
          const result = await client.query(
            `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=$1 WHERE id=$2`,
            [config, run],
          );
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }
      try {
        await expect(bind()).rejects.toMatchObject({
          code: '42501',
          message: 'permission denied for table repository_config_snapshots',
        });
        await admin.query(
          `GRANT UPDATE (id) ON ${f.table('repository_config_snapshots')} TO "${role}"`,
        );
        await expect(bind()).rejects.toMatchObject({
          code: '42501',
          message: 'permission denied for table commit_snapshots',
        });
        await admin.query(`GRANT UPDATE (id) ON ${f.table('commit_snapshots')} TO "${role}"`);
        expect((await bind()).rowCount).toBe(1);
        for (const table of ['repository_config_snapshots', 'commit_snapshots']) {
          const privileges = await admin.query(
            `SELECT has_table_privilege($1,$2,'UPDATE') AS table_update,
              has_column_privilege($1,$2,'id','UPDATE') AS lock_column,
              has_table_privilege($1,$2,'INSERT') AS insert,
              has_table_privilege($1,$2,'DELETE') AS delete,
              has_table_privilege($1,$2,'TRUNCATE') AS truncate`,
            [role, f.table(table)],
          );
          expect(privileges.rows).toEqual([
            {
              table_update: false,
              lock_column: true,
              insert: false,
              delete: false,
              truncate: false,
            },
          ]);
        }
        expect(
          (
            await admin.query(
              `SELECT repository_config_snapshot_id FROM ${f.table('review_runs')} WHERE id=$1`,
              [run],
            )
          ).rows,
        ).toEqual([{ repository_config_snapshot_id: config }]);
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
      ).rejects.toMatchObject({
        code: '23514',
        message: 'verified capture base does not match configuration',
      });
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
        ).rejects.toMatchObject({
          code: '55P03',
          message: 'canceling statement due to lock timeout',
        });
        await c2.query('ROLLBACK');
        await c1.query('COMMIT');
        await expect(
          admin.query(
            `UPDATE ${f.table('review_runs')} SET repository_config_snapshot_id=$1 WHERE id=$2`,
            [cfg, run],
          ),
        ).rejects.toMatchObject({ code: '23514', message: 'verified configuration unavailable' });
        await expect(
          admin.query(
            `UPDATE ${f.table('repository_config_snapshots')}
             SET source_blob_sha=$1,canonical_document='{}',canonical_digest=$2 WHERE id=$3`,
            ['d'.repeat(40), hash('{}'), cfg],
          ),
        ).rejects.toMatchObject({
          code: '23514',
          message: 'verified configuration provenance is immutable',
        });
        expect(
          (
            await admin.query(
              `SELECT source_blob_sha,canonical_document,canonical_digest FROM ${f.table('repository_config_snapshots')} WHERE id=$1`,
              [cfg],
            )
          ).rows,
        ).toEqual([{ source_blob_sha: null, canonical_document: null, canonical_digest: null }]);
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
