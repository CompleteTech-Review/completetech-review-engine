import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TenantDatabaseError } from '../src/tenant-database.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe.skipIf(!enabled)('verified snapshot SQL integrity and retention boundaries', () => {
  let fixture: Awaited<ReturnType<typeof startSnapshotAdmissionFixture>>;
  let native: Pool;
  beforeAll(async () => {
    fixture = await startSnapshotAdmissionFixture();
    native = new Pool({ connectionString: fixture.serviceConnectionString, max: 1 });
    const role = await native.query(
      `SELECT current_user=session_user AS authenticated,rolsuper,rolbypassrls,
       EXISTS(SELECT 1 FROM pg_class WHERE relnamespace=$1::regnamespace AND relowner=r.oid) AS owns
       FROM pg_roles r WHERE rolname=current_user`,
      [fixture.schema],
    );
    expect(role.rows).toEqual([
      { authenticated: true, rolsuper: false, rolbypassrls: false, owns: false },
    ]);
    await fixture.postgres.admin.query(
      `GRANT DELETE ON ${fixture.table('commit_snapshots')} TO snapshot_admission_service`,
    );
  }, 30_000);
  afterAll(async () => {
    await native?.end();
    await fixture?.close();
  });

  async function candidate() {
    const binding = await fixture.seedBinding();
    const pullRequestId = randomUUID();
    await fixture.postgres.admin.query(
      `INSERT INTO ${fixture.table('pull_requests')}
       (id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
       VALUES($1,$2,$3,7,'Fixture title','fixture-author','main','feature','open')`,
      [pullRequestId, binding.tenantId, binding.repositoryId],
    );
    const document = {
      schemaVersion: 1,
      app: binding.app,
      installationId: binding.githubInstallationId,
      repositoryId: binding.githubRepositoryId,
      owner: binding.owner,
      repo: binding.repo,
      pullNumber: 7,
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
      mergeBaseSha: 'c'.repeat(40),
      files: [],
      diff: '',
    };
    return {
      binding,
      pullRequestId,
      document,
      row: {
        id: randomUUID(),
        tenant_id: binding.tenantId,
        repository_id: binding.repositoryId,
        pull_request_id: pullRequestId,
        head_sha: document.headSha,
        base_sha: document.baseSha,
        diff: document.diff,
        files: document.files,
        capture_document: JSON.stringify(document),
        capture_content_hash: createHash('sha256').update(JSON.stringify(document)).digest('hex'),
        capture_app_namespace: binding.app,
        capture_installation_id: binding.installationId,
        capture_github_app_id: binding.githubAppId,
        merge_base_sha: document.mergeBaseSha,
      } as Record<string, unknown>,
    };
  }

  function insertion(row: Record<string, unknown>) {
    const columns = Object.keys(row);
    // Column names are test-owned constants; values remain parameterized.
    return {
      sql: `INSERT INTO commit_snapshots (${columns.join(',')})
        VALUES (${columns.map((_, index) => `$${index + 1}`).join(',')}) RETURNING id`,
      values: columns.map((column) =>
        column === 'files' ? JSON.stringify(row[column]) : row[column],
      ),
    };
  }

  async function insert(row: Record<string, unknown>, tenantId: string) {
    const { sql, values } = insertion(row);
    return fixture.database.transaction(tenantId, (queries) => queries.query(sql, values));
  }

  async function tenantRows(tenantId: string) {
    return fixture.database.transaction(tenantId, async (queries) => {
      const control = await queries.query('SELECT current_user AS role');
      expect(control.rows).toEqual([{ role: 'snapshot_admission_service' }]);
      return (await queries.query('SELECT * FROM commit_snapshots ORDER BY id')).rows;
    });
  }

  // The facade deliberately sanitizes server errors. Pair that contract with a
  // separately authenticated SQL probe and state checks, so setup errors cannot
  // pass as constraint enforcement. Never use the fixture admin for this probe.
  async function rejectsMutation(tenantId: string, sql: string, values: unknown[], code: string) {
    const before = await tenantRows(tenantId);
    const denied = fixture.database.transaction(tenantId, (queries) => queries.query(sql, values));
    await expect(denied).rejects.toBeInstanceOf(TenantDatabaseError);
    await expect(denied).rejects.toMatchObject({
      name: 'TenantDatabaseError',
      reason: 'unavailable',
      message: 'Tenant database unavailable',
    });
    await expect(denied).rejects.not.toHaveProperty('code');
    await expect(denied).rejects.not.toHaveProperty('cause');
    expect(await tenantRows(tenantId)).toEqual(before);
    const client: PoolClient = await native.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path=pg_catalog,"${fixture.schema}",pg_temp`);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      const control = await client.query(
        'SELECT current_user AS role,tenant_context_id() AS tenant',
      );
      expect(control.rows).toEqual([{ role: 'snapshot_admission_service', tenant: tenantId }]);
      await expect(client.query(sql, values)).rejects.toMatchObject({ code });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    // This fresh checked transaction also proves safe operation after rejection.
    expect(await tenantRows(tenantId)).toEqual(before);
  }

  async function rejectsInsert(row: Record<string, unknown>, tenantId: string) {
    const { sql, values } = insertion(row);
    await rejectsMutation(tenantId, sql, values, '23514');
  }

  function rehash(row: Record<string, unknown>, document: Record<string, unknown>) {
    row['capture_document'] = JSON.stringify(document);
    row['capture_content_hash'] = createHash('sha256')
      .update(row['capture_document'] as string)
      .digest('hex');
  }

  it('accepts a correctly hash-bound capture through the actual tenant role', async () => {
    const item = await candidate();
    const stored = await insert(item.row, item.binding.tenantId);
    expect(stored.rows).toEqual([{ id: item.row['id'] }]);
    const actual = await fixture.database.transaction(item.binding.tenantId, (queries) =>
      queries.query(
        'SELECT capture_document,capture_content_hash,merge_base_sha FROM commit_snapshots WHERE id=$1',
        [item.row['id']],
      ),
    );
    expect(actual.rows).toEqual([
      {
        capture_document: item.row['capture_document'],
        capture_content_hash: item.row['capture_content_hash'],
        merge_base_sha: item.document.mergeBaseSha,
      },
    ]);
  });

  it('accepts valid capture SQL using the separately authenticated runtime login', async () => {
    const item = await candidate();
    const client = await native.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path=pg_catalog,"${fixture.schema}",pg_temp`);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [item.binding.tenantId]);
      const { sql, values } = insertion(item.row);
      expect((await client.query(sql, values)).rows).toEqual([{ id: item.row['id'] }]);
      expect(
        (await client.query('SELECT capture_content_hash FROM commit_snapshots')).rows,
      ).toEqual([{ capture_content_hash: item.row['capture_content_hash'] }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await tenantRows(item.binding.tenantId)).toEqual([]);
  });

  it.each([
    ['capture_content_hash', '0'.repeat(64)],
    ['capture_document', '{}'],
    ['capture_document', '[]'],
    ['capture_document', '{"not-valid":'],
    ['capture_document', 'x'.repeat(10485761)],
    ['capture_document', null],
    ['capture_app_namespace', null],
    ['capture_installation_id', null],
    ['capture_github_app_id', null],
    ['merge_base_sha', null],
    ['base_sha', null],
    ['diff', null],
    ['files', {}],
  ])('rejects inconsistent or partial stored %s', async (column, value) => {
    const item = await candidate();
    item.row[column as string] = value;
    await rejectsInsert(item.row, item.binding.tenantId);
  });

  it.each([
    'schemaVersion',
    'app',
    'installationId',
    'repositoryId',
    'owner',
    'repo',
    'pullNumber',
    'headSha',
    'baseSha',
    'mergeBaseSha',
    'files',
    'diff',
  ])('rejects a missing document field even with a correct replacement digest: %s', async (key) => {
    const item = await candidate();
    const document: Record<string, unknown> = { ...item.document };
    delete document[key];
    rehash(item.row, document);
    await rejectsInsert(item.row, item.binding.tenantId);
  });

  it.each([
    ['app', 'planner'],
    ['installationId', 999999],
    ['repositoryId', 999999],
    ['owner', 'other'],
    ['repo', 'other'],
    ['pullNumber', 8],
    ['headSha', 'd'.repeat(40)],
    ['baseSha', 'e'.repeat(40)],
    ['mergeBaseSha', 'f'.repeat(40)],
    ['files', [{ filename: 'unexpected' }]],
    ['diff', 'changed'],
  ])(
    'rejects a rehashed document that contradicts the actual row or authority: %s',
    async (key, value) => {
      const item = await candidate();
      const document: Record<string, unknown> = { ...item.document, [key as string]: value };
      rehash(item.row, document);
      await rejectsInsert(item.row, item.binding.tenantId);
    },
  );

  it('rejects cross-App installation provenance even if document and digest agree', async () => {
    const item = await candidate();
    item.row['capture_app_namespace'] = 'planner';
    rehash(item.row, { ...item.document, app: 'planner' });
    await rejectsInsert(item.row, item.binding.tenantId);
  });

  it.each(['suspended', 'archived'] as const)(
    'rejects a new capture for %s authority',
    async (state) => {
      const item = await candidate();
      if (state === 'suspended') {
        await fixture.postgres.admin.query(
          `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
          [item.binding.installationId],
        );
      } else {
        await fixture.postgres.admin.query(
          `UPDATE ${fixture.table('repositories')} SET archived=true WHERE id=$1`,
          [item.binding.repositoryId],
        );
      }
      await rejectsInsert(item.row, item.binding.tenantId);
    },
  );

  it('retains existing capture provenance after the installation is suspended', async () => {
    const item = await candidate();
    await insert(item.row, item.binding.tenantId);
    await fixture.postgres.admin.query(
      `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
      [item.binding.installationId],
    );
    const result = await fixture.database.transaction(item.binding.tenantId, (queries) =>
      queries.query('SELECT capture_content_hash FROM commit_snapshots WHERE id=$1', [
        item.row['id'],
      ]),
    );
    expect(result.rows).toEqual([{ capture_content_hash: item.row['capture_content_hash'] }]);
  });

  it('does not expose or permit captures from another tenant', async () => {
    const item = await candidate();
    await insert(item.row, item.binding.tenantId);
    const other = await fixture.seedBinding();
    const result = await fixture.database.transaction(other.tenantId, (queries) =>
      queries.query('SELECT id FROM commit_snapshots WHERE id=$1', [item.row['id']]),
    );
    expect(result.rows).toEqual([]);
    const forged = { ...item.row, id: randomUUID(), tenant_id: other.tenantId };
    await rejectsInsert(forged, other.tenantId);
    expect((await tenantRows(item.binding.tenantId)).map((row) => row['id'])).toEqual([
      item.row['id'],
    ]);
  });

  it('rejects every update and provenance downgrade of an already verified capture', async () => {
    const item = await candidate();
    await insert(item.row, item.binding.tenantId);
    for (const assignment of [
      'diff=diff',
      "diff='modified'",
      'capture_document=NULL,capture_content_hash=NULL,capture_app_namespace=NULL,capture_installation_id=NULL,capture_github_app_id=NULL,merge_base_sha=NULL',
    ]) {
      await rejectsMutation(
        item.binding.tenantId,
        `UPDATE commit_snapshots SET ${assignment} WHERE id=$1`,
        [item.row['id']],
        '23514',
      );
    }
  });

  it('keeps legacy rows explicitly unverified and rejects upgrading provenance by UPDATE', async () => {
    const item = await candidate();
    const legacy = { ...item.row };
    for (const key of [
      'capture_document',
      'capture_content_hash',
      'capture_app_namespace',
      'capture_installation_id',
      'capture_github_app_id',
      'merge_base_sha',
    ])
      delete legacy[key];
    await insert(legacy, item.binding.tenantId);
    await fixture.database.transaction(item.binding.tenantId, (queries) =>
      queries.query("UPDATE commit_snapshots SET diff='legacy' WHERE id=$1", [item.row['id']]),
    );
    await rejectsMutation(
      item.binding.tenantId,
      'UPDATE commit_snapshots SET capture_document=$1 WHERE id=$2',
      [item.row['capture_document'], item.row['id']],
      '23514',
    );
  });

  it('denies runtime deletion despite a DELETE grant and permits deliberate administrator deletion', async () => {
    const item = await candidate();
    await insert(item.row, item.binding.tenantId);
    await rejectsMutation(
      item.binding.tenantId,
      'DELETE FROM commit_snapshots WHERE id=$1',
      [item.row['id']],
      '42501',
    );
    const result = await fixture.postgres.admin.query(
      `DELETE FROM ${fixture.table('commit_snapshots')} WHERE id=$1 RETURNING id`,
      [item.row['id']],
    );
    expect(result.rows).toEqual([{ id: item.row['id'] }]);
  });

  it('permits the actual non-superuser schema owner to apply tenant-scoped retention', async () => {
    const item = await candidate();
    await insert(item.row, item.binding.tenantId);
    const client = await fixture.postgres.worker.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [item.binding.tenantId]);
      const role = await client.query<{ rolsuper: boolean }>(
        'SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname=current_user',
      );
      expect(role.rows[0]?.rolsuper).toBe(false);
      const result = await client.query(
        `DELETE FROM ${fixture.table('commit_snapshots')} WHERE id=$1 RETURNING id`,
        [item.row['id']],
      );
      expect(result.rows).toEqual([{ id: item.row['id'] }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('preserves the existing run foreign key even for deliberate administrator deletion', async () => {
    const item = await candidate();
    await insert(item.row, item.binding.tenantId);
    const runId = randomUUID();
    await fixture.postgres.admin.query(
      `INSERT INTO ${fixture.table('review_runs')}
       (id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha)
       VALUES($1,$2,$3,$4,$5,$6)`,
      [
        runId,
        item.binding.tenantId,
        item.binding.repositoryId,
        item.pullRequestId,
        item.row['id'],
        item.document.headSha,
      ],
    );
    await expect(
      fixture.postgres.admin.query(`DELETE FROM ${fixture.table('commit_snapshots')} WHERE id=$1`, [
        item.row['id'],
      ]),
    ).rejects.toMatchObject({ code: '23503' });
    await fixture.postgres.admin.query(`DELETE FROM ${fixture.table('review_runs')} WHERE id=$1`, [
      runId,
    ]);
  });

  it('refuses a provenance downgrade with retained captures and rolls back FORCE RLS changes', async () => {
    const item = await candidate();
    await insert(item.row, item.binding.tenantId);
    const down = await readFile(
      new URL('../migrations/0028_immutable_commit_snapshots.down.sql', import.meta.url),
      'utf8',
    );
    const client = await fixture.postgres.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path="${fixture.schema}",pg_catalog`);
      await expect(client.query(down)).rejects.toMatchObject({ code: '23514' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    const state = await fixture.postgres.admin.query<{ relforcerowsecurity: boolean }>(
      `SELECT relforcerowsecurity FROM pg_catalog.pg_class WHERE oid=$1::regclass`,
      [fixture.table('commit_snapshots')],
    );
    expect(state.rows[0]?.relforcerowsecurity).toBe(true);
  });

  it('can reverse the migration only after verified captures have been deliberately removed', async () => {
    const down = await readFile(
      new URL('../migrations/0028_immutable_commit_snapshots.down.sql', import.meta.url),
      'utf8',
    );
    const client = await fixture.postgres.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path="${fixture.schema}",pg_catalog`);
      await client.query('DELETE FROM commit_snapshots WHERE capture_document IS NOT NULL');
      await client.query(down);
      const remaining = await client.query(
        'SELECT attname FROM pg_catalog.pg_attribute WHERE attrelid=$1::regclass AND attname=$2 AND NOT attisdropped',
        [fixture.table('commit_snapshots'), 'capture_document'],
      );
      expect(remaining.rows).toEqual([]);
    } finally {
      // Keep the test schema intact; this is an actual transactional inverse rehearsal.
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
