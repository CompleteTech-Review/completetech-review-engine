import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannerHash, startPlannerFixture } from './support/planner-fixture.js';

const enabled = process.env['CTR_FIXTURE_TESTS'] === '1';
describe.skipIf(!enabled)('planning manifest evidence', () => {
  let f: Awaited<ReturnType<typeof startPlannerFixture>>;
  beforeAll(async () => {
    f = await startPlannerFixture();
  }, 30_000);
  afterAll(async () => {
    await f?.close();
  }, 15_000);

  it('permits empty rollback and refuses to discard retained evidence', async () => {
    const down = await readFile(
      new URL('../migrations/0064_planning_manifest.down.sql', import.meta.url),
      'utf8',
    );
    const c = await f.postgres.worker.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL search_path TO "${f.schema}", public`);
      await c.query(down);
      expect(
        (await c.query("SELECT to_regclass('planner_manifests') AS relation")).rows[0].relation,
      ).toBeNull();
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('pins a committed sealed scope, freezes a complete plan and records matching readbacks', async () => {
    const b = await f.seedBinding();
    const other = await f.seedBinding();
    const preview = await f.store.putPreview(f.previewInput(b));
    const q = (sql: string, values: unknown[] = []) => f.postgres.admin.query(sql, values);
    const t = f.table;
    const interview = (
      await q(
        `INSERT INTO ${t('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'planning',1) RETURNING id`,
        [b.tenantId, preview.sessionId, b.repositoryId],
      )
    ).rows[0].id as string;
    const projection = {
      interview_id: interview,
      summary: 'Summary',
      requirements: [],
      recommendations: [],
      verifier_checks: [],
    };
    const documentJson = (
      await q('SELECT $1::jsonb::text AS document', [JSON.stringify(projection)])
    ).rows[0].document as string;
    const revision = await f.store.putPreview({
      ...f.previewInput(b),
      documentJson,
      contentHash: plannerHash(documentJson),
    });
    const draft = (
      await q(
        `SELECT id FROM ${t('planner_drafts')} WHERE tenant_id=$1 AND session_id=$2 AND version=$3`,
        [b.tenantId, preview.sessionId, revision.version],
      )
    ).rows[0].id as string;
    await q(
      `INSERT INTO ${t('planner_scope_drafts')} (tenant_id,draft_id,session_id,interview_id,summary) VALUES ($1,$2,$3,$4,'Summary')`,
      [b.tenantId, draft, preview.sessionId, interview],
    );
    const insertManifest = `INSERT INTO ${t('planner_manifests')} (tenant_id,session_id,draft_id) VALUES ($1,$2,$3) RETURNING id`;
    await expect(q(insertManifest, [b.tenantId, preview.sessionId, draft])).rejects.toThrow(
      'committed scope seal',
    );
    const scopeSeal = `INSERT INTO ${t('planner_scope_posts')} (tenant_id,draft_id,kind) VALUES ($1,$2,'seal')`;
    const beforeCommit = await f.postgres.admin.connect();
    try {
      await beforeCommit.query('BEGIN');
      await beforeCommit.query(scopeSeal, [b.tenantId, draft]);
      await expect(
        beforeCommit.query(insertManifest, [b.tenantId, preview.sessionId, draft]),
      ).rejects.toThrow('committed scope seal');
    } finally {
      await beforeCommit.query('ROLLBACK');
      beforeCommit.release();
    }
    await q(scopeSeal, [b.tenantId, draft]);
    await expect(q(insertManifest, [other.tenantId, preview.sessionId, draft])).rejects.toThrow();
    const isolated = await f.postgres.admin.connect();
    try {
      await isolated.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await expect(
        isolated.query(insertManifest, [b.tenantId, preview.sessionId, draft]),
      ).rejects.toMatchObject({ code: '25001' });
    } finally {
      await isolated.query('ROLLBACK');
      isolated.release();
    }
    const manifest = (await q(insertManifest, [b.tenantId, preview.sessionId, draft])).rows[0]
      .id as string;
    const item = `INSERT INTO ${t('planner_plan_items')} (tenant_id,manifest_id,item_key,position,action,expected_digest,expected_object_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`;
    const digest = 'a'.repeat(64);
    const seal = `INSERT INTO ${t('planner_manifest_seals')} (tenant_id,manifest_id) VALUES ($1,$2)`;
    await expect(q(seal, [b.tenantId, manifest])).rejects.toThrow('nonempty contiguous');
    await q(item, [b.tenantId, manifest, 'issue:one', 1, 'create', digest, null]);
    await expect(
      q(item, [b.tenantId, manifest, 'bad', 3, 'update', digest, null]),
    ).rejects.toMatchObject({ code: '23514' });
    // The seal must wait for a concurrent item insertion and include that item.
    const writer = await f.postgres.admin.connect();
    const freezer = await f.postgres.admin.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(item, [b.tenantId, manifest, 'label:two', 2, 'no_op', digest, 'existing']);
      await freezer.query('BEGIN');
      const freezerPid = (await freezer.query('SELECT pg_backend_pid() AS pid')).rows[0]
        .pid as number;
      const pending = freezer.query(seal, [b.tenantId, manifest]);
      // Observe the lock wait before committing, rather than depending on a delay.
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i++) {
        const result = await q('SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked', [
          freezerPid,
        ]);
        blocked = result.rows[0].blocked as boolean;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      await writer.query('COMMIT');
      await pending;
      await freezer.query('COMMIT');
    } finally {
      await writer.query('ROLLBACK');
      await freezer.query('ROLLBACK');
      writer.release();
      freezer.release();
    }
    await expect(
      q(item, [b.tenantId, manifest, 'late', 3, 'create', digest, null]),
    ).rejects.toThrow('manifest is sealed');
    const approvalSql = `INSERT INTO ${t('planner_plan_approvals')} (tenant_id,manifest_id,session_id,draft_id,actor_id,permission,permission_source,permission_checked_at) VALUES ($1,$2,$3,$4,1,$5,'github_live',clock_timestamp()) RETURNING id`;
    await expect(
      q(approvalSql, [b.tenantId, manifest, preview.sessionId, draft, 'read']),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      q(approvalSql, [b.tenantId, manifest, preview.sessionId, randomUUID(), 'write']),
    ).rejects.toMatchObject({ code: '23503' });
    // A seal created in this transaction cannot be used until it commits.
    const secondManifest = (await q(insertManifest, [b.tenantId, preview.sessionId, draft])).rows[0]
      .id as string;
    await q(item, [b.tenantId, secondManifest, 'one', 1, 'create', digest, null]);
    const tx = await f.postgres.admin.connect();
    try {
      await tx.query('BEGIN');
      await tx.query(seal, [b.tenantId, secondManifest]);
      await expect(
        tx.query(approvalSql, [b.tenantId, secondManifest, preview.sessionId, draft, 'write']),
      ).rejects.toThrow('committed manifest seal');
    } finally {
      await tx.query('ROLLBACK');
      tx.release();
    }
    const receiptSql = `INSERT INTO ${t('planner_write_receipts')} (tenant_id,manifest_id,approval_id,actor_id,permission,permission_source,permission_checked_at) VALUES ($1,$2,$3,1,'write','github_live',clock_timestamp()) RETURNING id`;
    const approvalTx = await f.postgres.admin.connect();
    try {
      await approvalTx.query('BEGIN');
      const pendingApproval = (
        await approvalTx.query(approvalSql, [
          b.tenantId,
          manifest,
          preview.sessionId,
          draft,
          'write',
        ])
      ).rows[0].id as string;
      await expect(
        approvalTx.query(receiptSql, [b.tenantId, manifest, pendingApproval]),
      ).rejects.toThrow('committed approval');
    } finally {
      await approvalTx.query('ROLLBACK');
      approvalTx.release();
    }
    const approval = (
      await q(approvalSql, [b.tenantId, manifest, preview.sessionId, draft, 'write'])
    ).rows[0].id as string;
    const receipt = (await q(receiptSql, [b.tenantId, manifest, approval])).rows[0].id as string;
    const complete = `INSERT INTO ${t('planner_write_receipt_completions')} (tenant_id,receipt_id) VALUES ($1,$2)`;
    const observation = `INSERT INTO ${t('planner_write_receipt_items')} (tenant_id,receipt_id,manifest_id,item_key,object_id,observed_digest,observed_at) VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp())`;
    await expect(q(complete, [b.tenantId, receipt])).rejects.toThrow('all planned readbacks');
    await expect(
      q(observation, [b.tenantId, receipt, manifest, 'issue:one', 'new', 'b'.repeat(64)]),
    ).rejects.toThrow('does not match');
    await q(observation, [b.tenantId, receipt, manifest, 'issue:one', 'new', digest]);
    await expect(
      q(observation, [b.tenantId, receipt, manifest, 'label:two', 'wrong', digest]),
    ).rejects.toThrow('does not match');
    // Completion must wait for a concurrent readback and then see its commit.
    const readbackWriter = await f.postgres.admin.connect();
    const completer = await f.postgres.admin.connect();
    let pendingCompletion: Promise<unknown> | undefined;
    try {
      await readbackWriter.query('BEGIN');
      await readbackWriter.query(observation, [
        b.tenantId,
        receipt,
        manifest,
        'label:two',
        'existing',
        digest,
      ]);
      await completer.query('BEGIN');
      await completer.query("SET LOCAL statement_timeout = '10s'");
      const pid = (await completer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
      pendingCompletion = completer.query(complete, [b.tenantId, receipt]);
      // Attach a rejection handler immediately, including on a timeout or failed assertion.
      void pendingCompletion.catch(() => {});
      let blocked = false;
      for (let i = 0; i < 1000 && !blocked; i++) {
        blocked = (await q('SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked', [pid]))
          .rows[0].blocked as boolean;
      }
      expect(blocked).toBe(true);
      await readbackWriter.query('COMMIT');
      await pendingCompletion;
      await completer.query('COMMIT');
    } finally {
      await readbackWriter.query('ROLLBACK');
      await pendingCompletion?.catch(() => {});
      await completer.query('ROLLBACK');
      readbackWriter.release();
      completer.release();
    }
    await expect(
      q(observation, [b.tenantId, receipt, manifest, 'issue:one', 'new', digest]),
    ).rejects.toThrow('receipt is complete');
    await expect(
      q(`UPDATE ${t('planner_plan_approvals')} SET actor_id=2 WHERE id=$1`, [approval]),
    ).rejects.toThrow();
    for (const name of [
      'planner_manifests',
      'planner_plan_items',
      'planner_manifest_seals',
      'planner_plan_approvals',
      'planner_write_receipts',
      'planner_write_receipt_items',
      'planner_write_receipt_completions',
    ]) {
      await q(`GRANT SELECT, INSERT ON ${t(name)} TO planner_fixture_service`);
    }
    expect(
      (
        await f.database.transaction(other.tenantId, (tx) =>
          tx.query('SELECT * FROM planner_manifests'),
        )
      ).rows,
    ).toHaveLength(0);
    await expect(
      f.database.transaction(other.tenantId, (tx) =>
        tx.query(insertManifest, [b.tenantId, preview.sessionId, draft]),
      ),
    ).rejects.toThrow();
    const down = await readFile(
      new URL('../migrations/0064_planning_manifest.down.sql', import.meta.url),
      'utf8',
    );
    const c = await f.postgres.worker.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL search_path TO "${f.schema}", public`);
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [other.tenantId]);
      expect((await c.query('SELECT * FROM planner_manifests')).rows).toHaveLength(0);
      await expect(c.query(down)).rejects.toMatchObject({ code: '23514' });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
