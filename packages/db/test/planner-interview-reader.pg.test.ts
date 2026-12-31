import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readPlannerInterview } from '../src/planner-interview-reader.js';
import { plannerHash, startPlannerFixture } from './support/planner-fixture.js';

const enabled = process.env['CTR_FIXTURE_TESTS'] === '1';

describe.skipIf(!enabled)('sealed planner interview reader with PostgreSQL', () => {
  let f: Awaited<ReturnType<typeof startPlannerFixture>>;
  beforeAll(async () => {
    f = await startPlannerFixture();
  }, 30_000);
  afterAll(async () => {
    await f?.close();
  }, 15_000);

  it('isolates exact scope and preserves unanswered questions and accepted revisions', async () => {
    const b = await f.seedBinding();
    const other = await f.seedBinding();
    const firstSession = await f.store.putPreview(f.previewInput(b, 7));
    const secondSession = await f.store.putPreview(f.previewInput(b, 8));
    const otherSession = await f.store.putPreview(f.previewInput(other, 7));
    const q = (sql: string, values: unknown[] = []) => f.postgres.admin.query(sql, values);
    const t = f.table;
    const createInterview = async (binding: typeof b, sessionId: string, key: string) =>
      (
        await q(
          `INSERT INTO ${t('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,$4,2) RETURNING id`,
          [binding.tenantId, sessionId, binding.repositoryId, key],
        )
      ).rows[0]!.id as string;
    const first = await createInterview(b, firstSession.sessionId, 'first');
    const second = await createInterview(b, secondSession.sessionId, 'second');
    const third = await createInterview(other, otherSession.sessionId, 'other');
    const engagement = `INSERT INTO ${t('planner_interview_engagements')} (tenant_id,interview_id,specialist_id,reason) VALUES ($1,$2,'security','Data handling')`;
    await q(engagement, [b.tenantId, first]);
    await q(engagement, [b.tenantId, second]);
    await q(engagement, [other.tenantId, third]);

    const makeRound = async (
      binding: typeof b,
      interviewId: string,
      sessionId: string,
      commentId: number,
    ) => {
      const body = 'Fixture interview round';
      const roundId = (
        await q(
          `INSERT INTO ${t('planner_interview_rounds')} (tenant_id,interview_id,round_number,comment_id,bot_actor_id,body,body_hash) VALUES ($1,$2,1,$3,777,$4,$5) RETURNING id`,
          [binding.tenantId, interviewId, commentId, body, plannerHash(body)],
        )
      ).rows[0]!.id as string;
      const questionId = (
        await q(
          `INSERT INTO ${t('planner_interview_questions')} (tenant_id,interview_id,round_id,question_number,position,specialist_id,prompt) VALUES ($1,$2,$3,1,1,'security','Where is data stored?') RETURNING id`,
          [binding.tenantId, interviewId, roundId],
        )
      ).rows[0]!.id as string;
      await q(
        `INSERT INTO ${t('planner_interview_options')} (tenant_id,question_id,option_key,option_text) VALUES ($1,$2,'A','In region'),($1,$2,'B','Outside region')`,
        [binding.tenantId, questionId],
      );
      const emptyQuestionId = (
        await q(
          `INSERT INTO ${t('planner_interview_questions')} (tenant_id,interview_id,round_id,question_number,position,specialist_id,prompt) VALUES ($1,$2,$3,2,2,'security','What is the retention period?') RETURNING id`,
          [binding.tenantId, interviewId, roundId],
        )
      ).rows[0]!.id as string;
      await q(
        `INSERT INTO ${t('planner_interview_options')} (tenant_id,question_id,option_key,option_text) VALUES ($1,$2,'A','Short'),($1,$2,'B','Long')`,
        [binding.tenantId, emptyQuestionId],
      );
      await q(
        `INSERT INTO ${t('planner_interview_round_seals')} (tenant_id,round_id,interview_id) VALUES ($1,$2,$3)`,
        [binding.tenantId, roundId, interviewId],
      );
      return { roundId, questionId, sessionId };
    };
    const history = await makeRound(b, first, firstSession.sessionId, 99001);
    await makeRound(b, second, secondSession.sessionId, 99002);
    await makeRound(other, third, otherSession.sessionId, 99003);

    for (const [commentId, key, fenceOrder] of [
      [99001, 'A', 1],
      [99001, 'B', 2],
    ] as const) {
      const delivery = await f.seedDelivery({ binding: b, body: 'checked edit', commentId });
      const fenceId = (
        await q(
          `INSERT INTO ${t('planner_comment_fences')} (tenant_id,session_id,comment_id,reference_id) VALUES ($1,$2,$3,$4) RETURNING id`,
          [b.tenantId, firstSession.sessionId, commentId, delivery.referenceId],
        )
      ).rows[0]!.id as string;
      const observationId = (
        await q(
          `INSERT INTO ${t('planner_interview_observations')} (tenant_id,interview_id,round_id,reference_id,fence_id,event_updated_at,actor_id,actor_login,permission,permission_source,permission_checked_at,live_body_hash,outcome) VALUES ($1,$2,$3,$4,$5,now()+($6::int * interval '1 second'),123,'actor','write','github_live',now(),$7,'accepted') RETURNING id`,
          [
            b.tenantId,
            first,
            history.roundId,
            delivery.referenceId,
            fenceId,
            fenceOrder,
            plannerHash('checked edit'),
          ],
        )
      ).rows[0]!.id as string;
      await q(
        `INSERT INTO ${t('planner_interview_answers')} (tenant_id,interview_id,round_id,question_id,observation_id,option_key) VALUES ($1,$2,$3,$4,$5,$6)`,
        [b.tenantId, first, history.roundId, history.questionId, observationId, key],
      );
    }

    const selected = await readPlannerInterview(f.database, {
      tenantId: b.tenantId,
      repositoryId: b.repositoryId,
      sessionId: firstSession.sessionId,
    });
    expect(selected).toMatchObject({
      status: 'complete',
      engagements: [{ specialist_id: 'security', reason: 'Data handling' }],
      rounds: [
        {
          round_number: 1,
          questions: [
            { question_number: 1, answers: [{ option_key: 'A' }, { option_key: 'B' }] },
            { question_number: 2, answers: [] },
          ],
        },
      ],
    });
    expect(
      await readPlannerInterview(f.database, {
        tenantId: b.tenantId,
        repositoryId: b.repositoryId,
        sessionId: secondSession.sessionId,
      }),
    ).toMatchObject({
      status: 'complete',
      rounds: [{ questions: [{ question_number: 1 }, { question_number: 2 }] }],
    });
    expect(
      await readPlannerInterview(f.database, {
        tenantId: other.tenantId,
        repositoryId: other.repositoryId,
        sessionId: firstSession.sessionId,
      }),
    ).toBeNull();
    expect(
      await readPlannerInterview(f.database, {
        tenantId: b.tenantId,
        repositoryId: b.repositoryId,
        sessionId: otherSession.sessionId,
      }),
    ).toBeNull();
  }, 30_000);
});
