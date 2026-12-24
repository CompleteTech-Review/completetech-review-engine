import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPlannerFixture, plannerHash } from './support/planner-fixture.js';

const enabled = process.env['CTR_FIXTURE_TESTS'] === '1';

describe.skipIf(!enabled)('durable planner interview schema', () => {
  let f: Awaited<ReturnType<typeof startPlannerFixture>>;
  beforeAll(async () => {
    f = await startPlannerFixture();
  }, 30_000);
  afterAll(async () => {
    await f?.close();
  }, 15_000);

  it('permits a transactional downgrade of empty interview tables', async () => {
    const down = await readFile(
      new URL('../migrations/0053_planner_interview.down.sql', import.meta.url),
      'utf8',
    );
    const c = await f.postgres.worker.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL search_path TO "${f.schema}", public`);
      await c.query(
        await readFile(
          new URL('../migrations/0064_planning_manifest.down.sql', import.meta.url),
          'utf8',
        ),
      );
      await c.query(
        await readFile(
          new URL('../migrations/0059_planner_scope_drafts.down.sql', import.meta.url),
          'utf8',
        ),
      );
      await c.query(down);
      expect(
        (await c.query("SELECT to_regclass('planner_interviews') AS relation")).rows[0].relation,
      ).toBeNull();
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('rejects whitespace-only interview text and preserves nonblank text', async () => {
    const b = await f.seedBinding();
    const draft = await f.store.putPreview(f.previewInput(b));
    const q = (sql: string, values: unknown[] = []) => f.postgres.admin.query(sql, values);
    const t = f.table;
    const makeInterview = `INSERT INTO ${t('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,$4,1) RETURNING id`;
    for (const blank of ['\t', ' \n\r\t', '\f']) {
      await expect(
        q(makeInterview, [b.tenantId, draft.sessionId, b.repositoryId, blank]),
      ).rejects.toMatchObject({ code: '23514' });
    }
    const interview = (
      await q(makeInterview, [b.tenantId, draft.sessionId, b.repositoryId, ' \tkey '])
    ).rows[0].id as string;
    const engage = `INSERT INTO ${t('planner_interview_engagements')} (tenant_id,interview_id,specialist_id,reason) VALUES ($1,$2,$3,$4)`;
    for (const blank of ['\t', ' \n\r\t', '\f']) {
      await expect(q(engage, [b.tenantId, interview, 'security', blank])).rejects.toMatchObject({
        code: '23514',
      });
      await expect(q(engage, [b.tenantId, interview, blank, 'reason'])).rejects.toMatchObject({
        code: '23514',
      });
    }
    await q(engage, [b.tenantId, interview, 'security', ' \treason ']);
    const body = 'Question';
    const round = (
      await q(
        `INSERT INTO ${t('planner_interview_rounds')} (tenant_id,interview_id,round_number,comment_id,bot_actor_id,body,body_hash) VALUES ($1,$2,1,99124,777,$3,$4) RETURNING id`,
        [b.tenantId, interview, body, plannerHash(body)],
      )
    ).rows[0].id as string;
    const makeQuestion = `INSERT INTO ${t('planner_interview_questions')} (tenant_id,interview_id,round_id,question_number,position,specialist_id,prompt) VALUES ($1,$2,$3,1,1,'security',$4) RETURNING id`;
    for (const blank of ['\t', ' \n\r\t', '\f']) {
      await expect(q(makeQuestion, [b.tenantId, interview, round, blank])).rejects.toMatchObject({
        code: '23514',
      });
    }
    const question = (await q(makeQuestion, [b.tenantId, interview, round, ' \tprompt '])).rows[0]
      .id as string;
    const makeOption = `INSERT INTO ${t('planner_interview_options')} (tenant_id,question_id,option_key,option_text) VALUES ($1,$2,'A',$3)`;
    for (const blank of ['\t', ' \n\r\t', '\f']) {
      await expect(q(makeOption, [b.tenantId, question, blank])).rejects.toMatchObject({
        code: '23514',
      });
    }
    await q(makeOption, [b.tenantId, question, ' \toption ']);
  });

  it('binds immutable rounds, options and accepted answers to their tenant and fence', async () => {
    const b = await f.seedBinding();
    const other = await f.seedBinding();
    const draft = await f.store.putPreview(f.previewInput(b));
    const otherDraft = await f.store.putPreview(f.previewInput(other));
    const anotherDraft = await f.store.putPreview(f.previewInput(b, 8));
    const q = (sql: string, values: unknown[] = []) => f.postgres.admin.query(sql, values);
    const t = f.table;
    const interview = (
      await q(
        `INSERT INTO ${t('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'one',2) RETURNING id`,
        [b.tenantId, draft.sessionId, b.repositoryId],
      )
    ).rows[0].id as string;
    await expect(
      q(
        `INSERT INTO ${t('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'one',2)`,
        [b.tenantId, draft.sessionId, b.repositoryId],
      ),
    ).rejects.toThrow();
    await expect(
      q(
        `INSERT INTO ${t('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'one',2)`,
        [b.tenantId, anotherDraft.sessionId, b.repositoryId],
      ),
    ).rejects.toThrow();
    await expect(
      q(
        `INSERT INTO ${t('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'other',2)`,
        [b.tenantId, otherDraft.sessionId, b.repositoryId],
      ),
    ).rejects.toThrow();
    await q(
      `INSERT INTO ${t('planner_interview_engagements')} (tenant_id,interview_id,specialist_id,reason) VALUES ($1,$2,'security','Threat model')`,
      [b.tenantId, interview],
    );
    const body = 'Question 1\n- [ ] A\n- [ ] B';
    const round = (
      await q(
        `INSERT INTO ${t('planner_interview_rounds')} (tenant_id,interview_id,round_number,comment_id,bot_actor_id,body,body_hash) VALUES ($1,$2,1,1001,777,$3,$4) RETURNING id`,
        [b.tenantId, interview, body, plannerHash(body)],
      )
    ).rows[0].id as string;
    await expect(
      q(
        `INSERT INTO ${t('planner_interview_rounds')} (tenant_id,interview_id,round_number,comment_id,bot_actor_id,body,body_hash) VALUES ($1,$2,3,1002,777,$3,$4)`,
        [b.tenantId, interview, body, plannerHash(body)],
      ),
    ).rejects.toThrow();
    const question = (
      await q(
        `INSERT INTO ${t('planner_interview_questions')} (tenant_id,interview_id,round_id,question_number,position,specialist_id,prompt) VALUES ($1,$2,$3,1,1,'security','Which?') RETURNING id`,
        [b.tenantId, interview, round],
      )
    ).rows[0].id as string;
    await expect(
      q(
        `INSERT INTO ${t('planner_interview_round_seals')} (tenant_id,round_id,interview_id) VALUES ($1,$2,$3)`,
        [b.tenantId, round, interview],
      ),
    ).rejects.toThrow();
    await q(
      `INSERT INTO ${t('planner_interview_options')} (tenant_id,question_id,option_key,option_text) VALUES ($1,$2,'A','First'),($1,$2,'B','Second')`,
      [b.tenantId, question],
    );
    await q(
      `INSERT INTO ${t('planner_interview_round_seals')} (tenant_id,round_id,interview_id) VALUES ($1,$2,$3)`,
      [b.tenantId, round, interview],
    );
    await expect(
      q(
        `INSERT INTO ${t('planner_interview_options')} (tenant_id,question_id,option_key,option_text) VALUES ($1,$2,'C','Late')`,
        [b.tenantId, question],
      ),
    ).rejects.toThrow('sealed');
    await expect(
      q(`UPDATE ${t('planner_interview_rounds')} SET body='changed' WHERE id=$1`, [round]),
    ).rejects.toThrow();
    const delivery = await f.seedDelivery({ binding: b, body, commentId: 1001, action: 'edited' });
    let loaded = await f.store.loadDelivery({
      tenantId: b.tenantId,
      referenceId: delivery.referenceId,
    });
    const unavailable = `INSERT INTO ${t('planner_interview_observations')} (tenant_id,interview_id,round_id,reference_id,fence_id,actor_id,actor_login,permission,permission_source,permission_checked_at,outcome) VALUES ($1,$2,$3,$4,$5,123,'actor','none','unresolved',now(),'unavailable')`;
    const observationParams = () => [
      b.tenantId,
      interview,
      round,
      delivery.referenceId,
      loaded!.observationFence,
    ];
    await q(unavailable, observationParams());
    await expect(q(unavailable, observationParams())).rejects.toThrow();
    loaded = await f.store.loadDelivery({
      tenantId: b.tenantId,
      referenceId: delivery.referenceId,
    });
    await q(unavailable, observationParams());
    loaded = await f.store.loadDelivery({
      tenantId: b.tenantId,
      referenceId: delivery.referenceId,
    });
    const observation = (
      await q(
        `INSERT INTO ${t('planner_interview_observations')} (tenant_id,interview_id,round_id,reference_id,fence_id,event_updated_at,actor_id,actor_login,permission,permission_source,permission_checked_at,live_body_hash,outcome) VALUES ($1,$2,$3,$4,$5,now(),123,'actor','write','github_live',now(),$6,'accepted') RETURNING id`,
        [
          b.tenantId,
          interview,
          round,
          delivery.referenceId,
          loaded!.observationFence,
          plannerHash(body),
        ],
      )
    ).rows[0].id as string;
    loaded = await f.store.loadDelivery({
      tenantId: b.tenantId,
      referenceId: delivery.referenceId,
    });
    await expect(
      q(
        `INSERT INTO ${t('planner_interview_observations')} (tenant_id,interview_id,round_id,reference_id,fence_id,actor_id,actor_login,permission,permission_source,permission_checked_at,outcome) VALUES ($1,$2,$3,$4,$5,123,'actor','read','github_live',now(),'denied')`,
        observationParams(),
      ),
    ).rejects.toThrow();
    const attempts = await q(
      `SELECT outcome FROM ${t('planner_interview_observations')} WHERE tenant_id=$1 AND reference_id=$2 ORDER BY fence_id`,
      [b.tenantId, delivery.referenceId],
    );
    expect(attempts.rows.map((row) => row.outcome)).toEqual([
      'unavailable',
      'unavailable',
      'accepted',
    ]);
    await q(
      `INSERT INTO ${t('planner_interview_answers')} (tenant_id,interview_id,round_id,question_id,observation_id,option_key) VALUES ($1,$2,$3,$4,$5,'A')`,
      [b.tenantId, interview, round, question, observation],
    );
    await expect(
      q(
        `INSERT INTO ${t('planner_interview_answers')} (tenant_id,interview_id,round_id,question_id,observation_id,option_key) VALUES ($1,$2,$3,$4,$5,'B')`,
        [b.tenantId, interview, round, question, observation],
      ),
    ).rejects.toThrow();
    await expect(
      q(`DELETE FROM ${t('planner_interview_answers')} WHERE observation_id=$1`, [observation]),
    ).rejects.toThrow();
    await expect(
      q(
        `INSERT INTO ${t('planner_interview_answers')} (tenant_id,interview_id,round_id,question_id,observation_id,option_key) VALUES ($1,$2,$3,$4,$5,'Z')`,
        [b.tenantId, interview, round, question, observation],
      ),
    ).rejects.toThrow();
    const deniedDelivery = await f.seedDelivery({
      binding: b,
      body,
      commentId: 1001,
      action: 'edited',
    });
    const deniedLoaded = await f.store.loadDelivery({
      tenantId: b.tenantId,
      referenceId: deniedDelivery.referenceId,
    });
    const params = [
      b.tenantId,
      interview,
      round,
      deniedDelivery.referenceId,
      deniedLoaded!.observationFence,
    ];
    await expect(
      q(
        `INSERT INTO ${t('planner_interview_observations')} (tenant_id,interview_id,round_id,reference_id,fence_id,actor_id,actor_login,permission,permission_source,permission_checked_at,outcome) VALUES ($1,$2,$3,$4,$5,123,'actor','read','github_live',now(),'accepted')`,
        params,
      ),
    ).rejects.toThrow();
    const denied = (
      await q(
        `INSERT INTO ${t('planner_interview_observations')} (tenant_id,interview_id,round_id,reference_id,fence_id,actor_id,actor_login,permission,permission_source,permission_checked_at,outcome) VALUES ($1,$2,$3,$4,$5,123,'actor','read','github_live',now(),'denied') RETURNING id`,
        params,
      )
    ).rows[0].id as string;
    await expect(
      q(
        `INSERT INTO ${t('planner_interview_answers')} (tenant_id,interview_id,round_id,question_id,observation_id,option_key) VALUES ($1,$2,$3,$4,$5,'A')`,
        [b.tenantId, interview, round, question, denied],
      ),
    ).rejects.toThrow('accepted interview observation required');
    await f.postgres.admin.query(
      `GRANT SELECT ON ${t('planner_interviews')} TO planner_fixture_service`,
    );
    const isolated = await f.database.transaction(other.tenantId, async (tx) =>
      tx.query('SELECT id FROM planner_interviews'),
    );
    expect(isolated.rows).toHaveLength(0);
    await f.postgres.admin.query(
      `GRANT INSERT ON ${t('planner_interviews')} TO planner_fixture_service`,
    );
    await f.postgres.admin.query(
      `GRANT SELECT, INSERT ON ${t('planner_interview_engagements')} TO planner_fixture_service`,
    );
    await f.postgres.admin.query(
      `GRANT SELECT ON ${t('planner_interview_completions')} TO planner_fixture_service`,
    );
    await f.database.transaction(other.tenantId, async (tx) => {
      const row = await tx.query<{ id: string }>(
        `INSERT INTO planner_interviews (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'scoped',1) RETURNING id`,
        [other.tenantId, otherDraft.sessionId, other.repositoryId],
      );
      await tx.query(
        `INSERT INTO planner_interview_engagements (tenant_id,interview_id,specialist_id,reason) VALUES ($1,$2,'security','Guard')`,
        [other.tenantId, row.rows[0]!.id],
      );
    });
  });

  it('serializes completion against concurrent engagement insertion', async () => {
    const b = await f.seedBinding();
    const draft = await f.store.putPreview(f.previewInput(b));
    const row = await f.postgres.admin.query(
      `INSERT INTO ${f.table('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'race',1) RETURNING id`,
      [b.tenantId, draft.sessionId, b.repositoryId],
    );
    const id = row.rows[0].id as string;
    const first = await f.postgres.admin.connect();
    const second = await f.postgres.admin.connect();
    try {
      await first.query('BEGIN');
      await first.query(
        `INSERT INTO ${f.table('planner_interview_completions')} (tenant_id,interview_id) VALUES ($1,$2)`,
        [b.tenantId, id],
      );
      const insertion = second.query(
        `INSERT INTO ${f.table('planner_interview_engagements')} (tenant_id,interview_id,specialist_id,reason) VALUES ($1,$2,'security','Late')`,
        [b.tenantId, id],
      );
      const failure = expect(insertion).rejects.toThrow('interview is complete');
      await first.query('COMMIT');
      await failure;
    } finally {
      await first.query('ROLLBACK');
      first.release();
      second.release();
    }
  });

  it('rejects stale repeatable-read snapshots across sealing and completion', async () => {
    const b = await f.seedBinding();
    const draft = await f.store.putPreview(f.previewInput(b));
    const q = (sql: string, values: unknown[] = []) => f.postgres.admin.query(sql, values);
    const t = f.table;
    const interview = (
      await q(
        `INSERT INTO ${t('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'snapshot',1) RETURNING id`,
        [b.tenantId, draft.sessionId, b.repositoryId],
      )
    ).rows[0].id as string;
    await q(
      `INSERT INTO ${t('planner_interview_engagements')} (tenant_id,interview_id,specialist_id,reason) VALUES ($1,$2,'security','Review')`,
      [b.tenantId, interview],
    );
    const body = '- [ ] A';
    const round = (
      await q(
        `INSERT INTO ${t('planner_interview_rounds')} (tenant_id,interview_id,round_number,comment_id,bot_actor_id,body,body_hash) VALUES ($1,$2,1,99123,777,$3,$4) RETURNING id`,
        [b.tenantId, interview, body, plannerHash(body)],
      )
    ).rows[0].id as string;
    const question = (
      await q(
        `INSERT INTO ${t('planner_interview_questions')} (tenant_id,interview_id,round_id,question_number,position,specialist_id,prompt) VALUES ($1,$2,$3,1,1,'security','Which?') RETURNING id`,
        [b.tenantId, interview, round],
      )
    ).rows[0].id as string;
    await q(
      `INSERT INTO ${t('planner_interview_options')} (tenant_id,question_id,option_key,option_text) VALUES ($1,$2,'A','First')`,
      [b.tenantId, question],
    );
    const stale = await f.postgres.admin.connect();
    try {
      await stale.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await stale.query(`SELECT * FROM ${t('planner_interview_round_seals')} WHERE round_id=$1`, [
        round,
      ]);
      await q(
        `INSERT INTO ${t('planner_interview_round_seals')} (tenant_id,round_id,interview_id) VALUES ($1,$2,$3)`,
        [b.tenantId, round, interview],
      );
      for (const [sql, params] of [
        [
          `INSERT INTO ${t('planner_interview_options')} (tenant_id,question_id,option_key,option_text) VALUES ($1,$2,'B','Late')`,
          [b.tenantId, question],
        ],
        [
          `INSERT INTO ${t('planner_interview_questions')} (tenant_id,interview_id,round_id,question_number,position,specialist_id,prompt) VALUES ($1,$2,$3,2,2,'security','Late?')`,
          [b.tenantId, interview, round],
        ],
      ] as const) {
        await stale.query('SAVEPOINT before_insert');
        await expect(stale.query(sql, [...params])).rejects.toThrow(
          'require read committed isolation',
        );
        await stale.query('ROLLBACK TO SAVEPOINT before_insert');
      }
      await stale.query('ROLLBACK');

      const delivery = await f.seedDelivery({
        binding: b,
        body,
        commentId: 99123,
        action: 'edited',
      });
      const loaded = await f.store.loadDelivery({
        tenantId: b.tenantId,
        referenceId: delivery.referenceId,
      });
      const observation = (
        await q(
          `INSERT INTO ${t('planner_interview_observations')} (tenant_id,interview_id,round_id,reference_id,fence_id,event_updated_at,actor_id,actor_login,permission,permission_source,permission_checked_at,live_body_hash,outcome) VALUES ($1,$2,$3,$4,$5,now(),123,'actor','write','github_live',now(),$6,'accepted') RETURNING id`,
          [
            b.tenantId,
            interview,
            round,
            delivery.referenceId,
            loaded!.observationFence,
            plannerHash(body),
          ],
        )
      ).rows[0].id as string;
      await stale.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await stale.query(
        `SELECT * FROM ${t('planner_interview_completions')} WHERE interview_id=$1`,
        [interview],
      );
      await q(
        `INSERT INTO ${t('planner_interview_completions')} (tenant_id,interview_id) VALUES ($1,$2)`,
        [b.tenantId, interview],
      );
      await expect(
        stale.query(
          `INSERT INTO ${t('planner_interview_answers')} (tenant_id,interview_id,round_id,question_id,observation_id,option_key) VALUES ($1,$2,$3,$4,$5,'A')`,
          [b.tenantId, interview, round, question, observation],
        ),
      ).rejects.toThrow('require read committed isolation');
      await stale.query('ROLLBACK');
      await expect(
        q(
          `INSERT INTO ${t('planner_interview_answers')} (tenant_id,interview_id,round_id,question_id,observation_id,option_key) VALUES ($1,$2,$3,$4,$5,'A')`,
          [b.tenantId, interview, round, question, observation],
        ),
      ).rejects.toThrow('interview is complete');
      await stale.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
      await expect(
        stale.query(
          `INSERT INTO ${t('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'other',1)`,
          [b.tenantId, draft.sessionId, b.repositoryId],
        ),
      ).rejects.toThrow('require read committed isolation');
    } finally {
      await stale.query('ROLLBACK');
      stale.release();
    }
  });

  it('refuses downgrade with retained history', async () => {
    const down = await readFile(
      new URL('../migrations/0053_planner_interview.down.sql', import.meta.url),
      'utf8',
    );
    const c = await f.postgres.worker.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL search_path TO "${f.schema}", public`);
      await expect(c.query(down)).rejects.toThrow('retained interview history prevents downgrade');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
