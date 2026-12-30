import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannerHash, startPlannerFixture } from './support/planner-fixture.js';

const enabled = process.env['CTR_FIXTURE_TESTS'] === '1';

describe.skipIf(!enabled)('answer-driven planner steering on PostgreSQL', () => {
  let fixture: Awaited<ReturnType<typeof startPlannerFixture>>;
  beforeAll(async () => {
    fixture = await startPlannerFixture();
  }, 30_000);
  afterAll(async () => {
    await fixture?.close();
  }, 15_000);

  it('adds only answer-backed specialists atomically and preserves exact retries', async () => {
    const binding = await fixture.seedBinding();
    await fixture.store.putPreview(fixture.previewInput(binding));
    const firstBody = 'Question 1: Scope?\n- [ ] 1A Public\n- [ ] 1B Private';
    const firstScope = {
      tenantId: binding.tenantId,
      repositoryId: binding.repositoryId,
      issueNumber: 7,
      commentId: 71001,
    };
    const first = {
      ...firstScope,
      ...(await fixture.store.beginInterviewRegistration(firstScope)),
      sessionKey: 'steering-session',
      roundLimit: 3,
      roundNumber: 1,
      body: firstBody,
      bodyHash: plannerHash(firstBody),
      liveCommentHash: plannerHash(firstBody),
      liveAppId: binding.githubAppId,
      liveActorId: 333,
      verifiedAt: new Date().toISOString(),
      engagements: [{ specialistId: 'writer', reason: 'initial scope' }],
      questions: [
        {
          question: 1,
          position: 1,
          specialistId: 'writer',
          prompt: 'Scope?',
          options: [
            { key: 'A', text: 'Public' },
            { key: 'B', text: 'Private' },
          ],
        },
      ],
    };
    await fixture.store.registerInterviewRound(first);

    const answerBody = firstBody.replace('[ ] 1A', '[x] 1A');
    const event = await fixture.seedDelivery({
      binding,
      body: answerBody,
      commentId: firstScope.commentId,
      authorId: 333,
      senderId: 123,
      userType: 'Bot',
      senderType: 'User',
      action: 'edited',
      updatedAt: '2026-12-24T12:00:01Z',
    });
    const loaded = await fixture.store.loadDelivery(event);
    const accepted = {
      tenantId: binding.tenantId,
      referenceId: event.referenceId,
      observationFence: loaded!.observationFence!,
      actorId: 123,
      actorLogin: 'fixture-author',
      permission: 'write' as const,
      permissionSource: 'github_live' as const,
      permissionCheckedAt: new Date().toISOString(),
      liveReadConfirmed: true,
      liveScopeMatches: true,
      liveActorIsBot: true,
      liveCommentHash: plannerHash(answerBody),
      liveAppId: binding.githubAppId,
      liveActorId: 333,
      liveUpdatedAt: '2026-12-24T12:00:01Z',
    };
    expect((await fixture.store.recordInterviewDecision(accepted)).outcome).toBe('accepted');

    const secondBody = 'Question 2: Controls?\n- [ ] 2A Needed\n- [ ] 2B Optional';
    const secondScope = { ...firstScope, commentId: 71002 };
    const second = {
      ...secondScope,
      ...(await fixture.store.beginInterviewRegistration(secondScope)),
      sessionKey: first.sessionKey,
      roundLimit: first.roundLimit,
      roundNumber: 2,
      body: secondBody,
      bodyHash: plannerHash(secondBody),
      liveCommentHash: plannerHash(secondBody),
      liveAppId: binding.githubAppId,
      liveActorId: 333,
      verifiedAt: new Date().toISOString(),
      engagements: first.engagements,
      steeredEngagements: [
        {
          specialistId: 'security',
          reason: 'Review privacy controls',
          steeringRule: 'Private data requires security review',
          answer: { roundNumber: 1, question: 1, optionKey: 'A' },
        },
      ],
      questions: [
        {
          question: 2,
          position: 1,
          specialistId: 'security',
          prompt: 'Controls?',
          options: [
            { key: 'A', text: 'Needed' },
            { key: 'B', text: 'Optional' },
          ],
        },
      ],
    };
    const saved = await fixture.store.registerInterviewRound(second);
    expect(await fixture.store.registerInterviewRound(second)).toEqual(saved);
    await expect(
      fixture.store.registerInterviewRound({
        ...second,
        steeredEngagements: second.steeredEngagements.map((entry) => ({
          ...entry,
          reason: 'conflicting reason',
        })),
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await expect(
      fixture.store.registerInterviewRound({
        ...second,
        roundNumber: 3,
        commentId: 71003,
        registrationFence: (
          await fixture.store.beginInterviewRegistration({
            ...firstScope,
            commentId: 71003,
          })
        ).registrationFence,
        steeredEngagements: second.steeredEngagements.map((entry) => ({
          ...entry,
          answer: { ...entry.answer, roundNumber: 2 },
        })),
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });

    const engagements = await fixture.postgres.admin.query(
      `SELECT specialist_id,reason FROM ${fixture.table('planner_interview_engagements')} WHERE tenant_id=$1 ORDER BY specialist_id`,
      [binding.tenantId],
    );
    expect(engagements.rows).toEqual([
      { specialist_id: 'security', reason: 'Review privacy controls' },
      { specialist_id: 'writer', reason: 'initial scope' },
    ]);
  }, 30_000);
});
