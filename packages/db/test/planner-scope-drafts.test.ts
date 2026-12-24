import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannerHash, startPlannerFixture } from './support/planner-fixture.js';

const enabled = process.env['CTR_FIXTURE_TESTS'] === '1';
describe.skipIf(!enabled)('structured planner scopes', () => {
  let f: Awaited<ReturnType<typeof startPlannerFixture>>;
  beforeAll(async () => {
    f = await startPlannerFixture();
  }, 30_000);
  afterAll(async () => {
    await f?.close();
  }, 15_000);

  it('permits downgrade only when no scope data is retained', async () => {
    const down = await readFile(
      new URL('../migrations/0059_planner_scope_drafts.down.sql', import.meta.url),
      'utf8',
    );
    const client = await f.postgres.worker.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO "${f.schema}", public`);
      await client.query(
        await readFile(
          new URL('../migrations/0064_planning_manifest.down.sql', import.meta.url),
          'utf8',
        ),
      );
      await client.query(down);
      expect(
        (await client.query("SELECT to_regclass('planner_scope_drafts') AS relation")).rows[0]
          .relation,
      ).toBeNull();
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('binds a frozen scope to exact preview bytes before posting and rejects concurrent changes', async () => {
    const b = await f.seedBinding();
    const other = await f.seedBinding();
    const legacy = await f.store.putPreview(f.previewInput(b));
    const foreign = await f.store.putPreview(f.previewInput(other));
    const q = (sql: string, values: unknown[] = []) => f.postgres.admin.query(sql, values);
    const t = f.table;
    const interview = (
      await q(
        `INSERT INTO ${t('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'scope',1) RETURNING id`,
        [b.tenantId, legacy.sessionId, b.repositoryId],
      )
    ).rows[0].id as string;
    const projection = {
      interview_id: interview,
      summary: 'Summary',
      requirements: [
        { key: 'R1', description: 'Description', source: 'interview', status: 'decided' },
      ],
      recommendations: [{ key: 'REC1', specialist_id: 'security', body: 'Recommendation' }],
      verifier_checks: [{ key: 'V1', verifier: 'verifier', result: 'Recorded' }],
    };
    // PostgreSQL's jsonb text representation is the wire format checked by the seal.
    const documentJson = (
      await q('SELECT $1::jsonb::text AS document', [JSON.stringify(projection)])
    ).rows[0].document as string;
    const revision = await f.store.putPreview({
      ...f.previewInput(b),
      documentJson,
      contentHash: plannerHash(documentJson),
    });
    expect(revision.version).toBe(2);
    const draft = (
      await q(
        `SELECT id FROM ${t('planner_drafts')} WHERE tenant_id=$1 AND session_id=$2 AND version=2`,
        [b.tenantId, legacy.sessionId],
      )
    ).rows[0].id as string;
    const foreignDraft = (
      await q(`SELECT id FROM ${t('planner_drafts')} WHERE tenant_id=$1 AND session_id=$2`, [
        other.tenantId,
        foreign.sessionId,
      ])
    ).rows[0].id as string;
    const scope = `INSERT INTO ${t('planner_scope_drafts')} (tenant_id,draft_id,session_id,interview_id,summary) VALUES ($1,$2,$3,$4,'Summary')`;
    await expect(
      q(scope, [other.tenantId, foreignDraft, foreign.sessionId, interview]),
    ).rejects.toMatchObject({ code: '23503' });
    await q(scope, [b.tenantId, draft, legacy.sessionId, interview]);
    for (const name of [
      'planner_drafts',
      'planner_scope_drafts',
      'planner_scope_requirements',
      'planner_scope_recommendations',
      'planner_scope_verifier_checks',
      'planner_scope_posts',
    ]) {
      await q(`GRANT SELECT, INSERT ON ${t(name)} TO planner_fixture_service`);
    }
    expect(
      (
        await f.database.transaction(other.tenantId, (tx) =>
          tx.query('SELECT * FROM planner_scope_drafts'),
        )
      ).rows,
    ).toHaveLength(0);
    const requirement = `INSERT INTO ${t('planner_scope_requirements')} (tenant_id,draft_id,requirement_key,description,source,status) VALUES ($1,$2,$3,'Description',$4,$5)`;
    await expect(
      f.database.transaction(other.tenantId, (tx) =>
        tx.query(requirement, [b.tenantId, draft, 'foreign', 'source', 'proposed']),
      ),
    ).rejects.toThrow();
    const seal = `INSERT INTO ${t('planner_scope_posts')} (tenant_id,draft_id,kind) VALUES ($1,$2,'seal')`;
    const post = `INSERT INTO ${t('planner_scope_posts')} (tenant_id,draft_id,kind,comment_id) VALUES ($1,$2,'post',123)`;
    await expect(q(post, [b.tenantId, draft])).rejects.toThrow(
      'sealed in a committed transaction before posting',
    );
    await expect(q(seal, [b.tenantId, draft])).rejects.toThrow('does not match immutable preview');
    await expect(q(requirement, [b.tenantId, draft, 'bad', ' ', 'proposed'])).rejects.toMatchObject(
      { code: '23514' },
    );
    await expect(
      q(requirement, [b.tenantId, draft, 'bad', 'source', 'unknown']),
    ).rejects.toMatchObject({ code: '23514' });
    await q(requirement, [b.tenantId, draft, 'R1', 'interview', 'decided']);
    await q(
      `INSERT INTO ${t('planner_scope_recommendations')} VALUES ($1,$2,'REC1','security','Recommendation')`,
      [b.tenantId, draft],
    );
    await q(
      `INSERT INTO ${t('planner_scope_verifier_checks')} VALUES ($1,$2,'V1','verifier','Recorded')`,
      [b.tenantId, draft],
    );
    const freezer = await f.postgres.admin.connect();
    const writer = await f.postgres.admin.connect();
    try {
      await freezer.query('BEGIN');
      await freezer.query(seal, [b.tenantId, draft]);
      await expect(freezer.query('SAVEPOINT before_post')).resolves.toBeDefined();
      await expect(freezer.query(post, [b.tenantId, draft])).rejects.toThrow(
        'committed transaction',
      );
      await freezer.query('ROLLBACK TO SAVEPOINT before_post');
      const pending = writer.query(requirement, [
        b.tenantId,
        draft,
        'racing',
        'source',
        'proposed',
      ]);
      const failure = expect(pending).rejects.toThrow('immutable');
      await freezer.query('COMMIT');
      await failure;
    } finally {
      await freezer.query('ROLLBACK');
      freezer.release();
      writer.release();
    }
    await q(post, [b.tenantId, draft]);
    await expect(q(requirement, [b.tenantId, draft, 'R2', 'source', 'assumption'])).rejects.toThrow(
      'immutable',
    );
    await expect(
      q(`UPDATE ${t('planner_scope_requirements')} SET status='proposed' WHERE draft_id=$1`, [
        draft,
      ]),
    ).rejects.toThrow('immutable');
    await expect(
      q(`DELETE FROM ${t('planner_scope_posts')} WHERE draft_id=$1`, [draft]),
    ).rejects.toThrow();
    const down = await readFile(
      new URL('../migrations/0059_planner_scope_drafts.down.sql', import.meta.url),
      'utf8',
    );
    const client = await f.postgres.worker.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO "${f.schema}", public`);
      await client.query(
        await readFile(
          new URL('../migrations/0064_planning_manifest.down.sql', import.meta.url),
          'utf8',
        ),
      );
      await expect(client.query(down)).rejects.toThrow('retained planner scopes');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
  it('rejects noncanonical preview bytes and detects a child committed ahead of a seal', async () => {
    const b = await f.seedBinding();
    const legacy = await f.store.putPreview(f.previewInput(b));
    const q = (sql: string, values: unknown[] = []) => f.postgres.admin.query(sql, values);
    const t = f.table;
    const interview = (
      await q(
        `INSERT INTO ${t('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'race',1) RETURNING id`,
        [b.tenantId, legacy.sessionId, b.repositoryId],
      )
    ).rows[0].id as string;
    const projection = {
      interview_id: interview,
      summary: 'Summary',
      requirements: [],
      recommendations: [],
      verifier_checks: [],
    };
    const canonical = (await q('SELECT $1::jsonb::text AS document', [JSON.stringify(projection)]))
      .rows[0].document as string;
    const createScope = async (documentJson: string) => {
      const revision = await f.store.putPreview({
        ...f.previewInput(b),
        documentJson,
        contentHash: plannerHash(documentJson),
      });
      const draft = (
        await q(
          `SELECT id FROM ${t('planner_drafts')} WHERE tenant_id=$1 AND session_id=$2 AND version=$3`,
          [b.tenantId, legacy.sessionId, revision.version],
        )
      ).rows[0].id as string;
      await q(
        `INSERT INTO ${t('planner_scope_drafts')} (tenant_id,draft_id,session_id,interview_id,summary) VALUES ($1,$2,$3,$4,'Summary')`,
        [b.tenantId, draft, legacy.sessionId, interview],
      );
      return draft;
    };
    const seal = `INSERT INTO ${t('planner_scope_posts')} (tenant_id,draft_id,kind) VALUES ($1,$2,'seal')`;
    const noncanonical = await createScope(' ' + canonical);
    await expect(q(seal, [b.tenantId, noncanonical])).rejects.toThrow(
      'does not match immutable preview',
    );
    const draft = await createScope(canonical);
    const writer = await f.postgres.admin.connect();
    const freezer = await f.postgres.admin.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(
        `INSERT INTO ${t('planner_scope_requirements')} (tenant_id,draft_id,requirement_key,description,source,status) VALUES ($1,$2,'R','Unexpected','interview','proposed')`,
        [b.tenantId, draft],
      );
      const pending = freezer.query(seal, [b.tenantId, draft]);
      const failure = expect(pending).rejects.toThrow('does not match immutable preview');
      await writer.query('COMMIT');
      await failure;
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
      freezer.release();
    }
  });
});
