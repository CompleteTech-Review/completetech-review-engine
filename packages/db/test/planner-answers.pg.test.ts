import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlannerInterviewDecisionInput } from '../src/planner-store.js';
import { plannerHash, startPlannerFixture } from './support/planner-fixture.js';

const enabled = process.env['CTR_FIXTURE_TESTS'] === '1';

describe.skipIf(!enabled)('planner interview answers on PostgreSQL', () => {
  let fixture: Awaited<ReturnType<typeof startPlannerFixture>>;
  beforeAll(async () => {
    fixture = await startPlannerFixture();
  }, 30_000);
  afterAll(async () => {
    await fixture?.close();
  }, 15_000);

  it('seals a verified baseline and atomically audits authorized, denied, invalid and replayed edits', async () => {
    const binding = await fixture.seedBinding();
    await fixture.store.putPreview(fixture.previewInput(binding));
    const body = 'Round one\n- [ ] 5A Alpha\n- [ ] 5B Beta\n- [ ] 6A Yes\n- [ ] 6B No';
    const registration = {
      tenantId: binding.tenantId,
      repositoryId: binding.repositoryId,
      issueNumber: 7,
      sessionKey: 'session-one',
      roundLimit: 3,
      roundNumber: 1,
      commentId: 9001,
      body,
      bodyHash: plannerHash(body),
      liveCommentHash: plannerHash(body),
      liveAppId: binding.githubAppId,
      liveActorId: 333,
      verifiedAt: new Date().toISOString(),
      engagements: [
        { specialistId: 'writer', reason: 'clarify requirements' },
        { specialistId: 'A.writer', reason: 'review' },
      ],
      questions: [
        {
          question: 5,
          position: 1,
          specialistId: 'writer',
          prompt: 'First?',
          options: [
            { key: 'A', text: 'Alpha' },
            { key: 'B', text: 'Beta' },
          ],
        },
        {
          question: 6,
          position: 2,
          specialistId: 'writer',
          prompt: 'Second?',
          options: [
            { key: 'A', text: 'Yes' },
            { key: 'B', text: 'No' },
          ],
        },
      ],
    };
    const round = await fixture.store.registerInterviewRound(registration);
    expect(await fixture.store.registerInterviewRound(registration)).toEqual(round);
    await expect(
      fixture.store.registerInterviewRound({ ...registration, liveActorId: 334 }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    const time = (seconds: number) => `2026-12-24T12:00:${String(seconds).padStart(2, '0')}Z`;
    const answer = body.replace('[ ] 5A', '[x] 5A').replace('[ ] 6B', '[X] 6B');
    async function edit(
      content: string,
      seconds: number,
      permission: 'write' | 'read' = 'write',
      overrides: Partial<PlannerInterviewDecisionInput> = {},
    ) {
      const event = await fixture.seedDelivery({
        binding,
        body: content,
        commentId: 9001,
        authorId: 333,
        senderId: 123,
        userType: 'Bot',
        senderType: 'User',
        action: 'edited',
        updatedAt: time(seconds),
      });
      const acquired = await fixture.store.loadDelivery(event);
      expect(acquired?.observationFence).toBeTruthy();
      const observationFence = acquired!.observationFence!;
      const input = {
        tenantId: binding.tenantId,
        referenceId: event.referenceId,
        observationFence,
        actorId: 123,
        actorLogin: 'fixture-author',
        permission,
        permissionSource: 'github_live' as const,
        permissionCheckedAt: new Date().toISOString(),
        liveCommentHash: plannerHash(content),
        liveAppId: binding.githubAppId,
        liveActorId: 333,
        liveUpdatedAt: time(seconds),
        ...overrides,
      };
      expect(await fixture.store.getInterviewRound(input)).toMatchObject({
        roundId: round.roundId,
        body,
      });
      return { input, result: await fixture.store.recordInterviewDecision(input) };
    }
    const first = await edit(answer, 1);
    expect(first.result.outcome).toBe('accepted');
    expect(await fixture.store.recordInterviewDecision(first.input)).toEqual(first.result);
    const denied = await edit(answer, 2, 'read');
    expect(denied.result.outcome).toBe('denied');
    expect(
      await fixture.store.recordInterviewDecision({ ...denied.input, permission: 'write' }),
    ).toEqual(denied.result);
    expect((await edit(answer + '\nchanged', 3)).result.outcome).toBe('invalid');
    expect((await edit(answer, 3)).result.outcome).toBe('stale');
    expect((await edit(answer, 0)).result.outcome).toBe('stale');
    expect((await edit(body.replace('[ ] 5A', '[x] 5A'), 4)).result.outcome).toBe('invalid');
    expect(
      (
        await edit(
          body.replace('[ ] 5A', '[x] 5A').replace('[ ] 5B', '[x] 5B').replace('[ ] 6A', '[x] 6A'),
          5,
        )
      ).result.outcome,
    ).toBe('invalid');
    expect((await edit(answer, 6, 'write', { liveAppId: 999 })).result.outcome).toBe('stale');
    expect((await edit(answer, 7, 'write', { actorId: 456 })).result.outcome).toBe('stale');
    expect(
      (await edit(answer, 8, 'write', { permissionSource: 'unresolved', permission: 'none' }))
        .result.outcome,
    ).toBe('unavailable');
    const pending = await fixture.seedDelivery({
      binding,
      body: answer,
      commentId: 9001,
      authorId: 333,
      senderId: 123,
      userType: 'Bot',
      senderType: 'User',
      action: 'edited',
      updatedAt: time(9),
    });
    const acquired = await fixture.store.loadDelivery(pending);
    const superseding = await fixture.store.loadDelivery(pending);
    expect(acquired?.observationFence).not.toBe(superseding?.observationFence);
    await expect(
      fixture.store.recordInterviewDecision({
        ...first.input,
        referenceId: pending.referenceId,
        observationFence: acquired!.observationFence!,
        liveUpdatedAt: time(9),
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await fixture.postgres.admin.query(
      `INSERT INTO ${fixture.table('planner_interview_completions')} (tenant_id,interview_id) SELECT tenant_id,id FROM ${fixture.table('planner_interviews')} WHERE tenant_id=$1`,
      [binding.tenantId],
    );
    expect((await edit(answer, 10)).result.outcome).toBe('stale');
    const rows = await fixture.postgres.admin.query(
      `SELECT outcome,count(*)::int AS count FROM ${fixture.table('planner_interview_observations')} GROUP BY outcome`,
    );
    expect(Object.fromEntries(rows.rows.map((r) => [r.outcome, r.count]))).toEqual({
      accepted: 1,
      denied: 1,
      invalid: 3,
      stale: 5,
      unavailable: 1,
    });
    const answers = await fixture.postgres.admin.query(
      `SELECT option_key FROM ${fixture.table('planner_interview_answers')} ORDER BY option_key`,
    );
    expect(answers.rows.map((r) => r.option_key)).toEqual(['A', 'B']);
    await expect(
      fixture.database.transaction(binding.tenantId, async (q) =>
        q.query(
          `UPDATE ${fixture.table('planner_interview_rounds')} SET body='forged' WHERE id=$1`,
          [round.roundId],
        ),
      ),
    ).rejects.toThrow();
    const other = await fixture.seedBinding();
    expect(
      await fixture.store.getInterviewRound({ ...first.input, tenantId: other.tenantId }),
    ).toBeNull();
  }, 30_000);
});
