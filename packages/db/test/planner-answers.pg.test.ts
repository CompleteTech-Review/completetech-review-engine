import { readFile } from 'node:fs/promises';
import { AGENT_CATALOG } from '@ctr/core';
import { renderInterviewRound, resolveInterviewRubric } from '@ctr/core/interview-rubrics';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

  it('registers all 30 manifest-bound specialist rounds with exact checkbox text', async () => {
    expect(AGENT_CATALOG).toHaveLength(30);
    for (const { key, number } of AGENT_CATALOG) {
      const manifest: unknown = JSON.parse(
        await readFile(
          new URL(`../../../schemas/specialists/agent-${key}.v1.json`, import.meta.url),
          'utf8',
        ),
      );
      const rubric = resolveInterviewRubric(manifest);
      const round = renderInterviewRound(manifest, 1);
      if (!round || !rubric) throw new Error(`Missing interview rubric for ${key}`);
      const binding = await fixture.seedBinding();
      await fixture.store.putPreview(fixture.previewInput(binding));
      const scope = {
        tenantId: binding.tenantId,
        repositoryId: binding.repositoryId,
        issueNumber: 7,
        commentId: 90000 + number,
      };
      const verified = await fixture.store.beginInterviewRegistration(scope);
      const hash = plannerHash(round.body);
      const saved = await fixture.store.registerInterviewRound({
        ...scope,
        ...verified,
        ...round,
        sessionKey: `rubric-${key}`,
        roundLimit: 1,
        roundNumber: 1,
        bodyHash: hash,
        liveCommentHash: hash,
        liveAppId: binding.githubAppId,
        liveActorId: 333,
        verifiedAt: new Date().toISOString(),
        engagements: [{ specialistId: key, reason: rubric.scopeSignals[0]! }],
      });
      const stored = await fixture.postgres.admin.query(
        `SELECT q.question_number, q.specialist_id, q.prompt, o.option_key, o.option_text
           FROM ${fixture.table('planner_interview_questions')} q
           JOIN ${fixture.table('planner_interview_options')} o
             ON (o.tenant_id,o.question_id)=(q.tenant_id,q.id)
          WHERE q.tenant_id=$1 AND q.round_id=$2 ORDER BY q.position, o.option_key`,
        [binding.tenantId, saved.roundId],
      );
      expect(stored.rows, key).toEqual(
        round.questions.flatMap((question) =>
          question.options.map((option) => ({
            question_number: question.question,
            specialist_id: key,
            prompt: question.prompt,
            option_key: option.key,
            option_text: option.text,
          })),
        ),
      );
    }
  }, 30_000);

  async function raceFixture() {
    const binding = await fixture.seedBinding();
    await fixture.store.putPreview(fixture.previewInput(binding));
    const body = 'Question 1: Choose?\n- [ ] 1A Yes\n- [ ] 1B No';
    const commentId = 88001;
    const scope = {
      tenantId: binding.tenantId,
      repositoryId: binding.repositoryId,
      issueNumber: 7,
      commentId,
    };
    const registration = {
      ...scope,
      sessionKey: 'race-interview',
      roundLimit: 1,
      roundNumber: 1,
      body,
      bodyHash: plannerHash(body),
      liveCommentHash: plannerHash(body),
      liveAppId: binding.githubAppId,
      liveActorId: 333,
      verifiedAt: new Date().toISOString(),
      engagements: [{ specialistId: 'writer', reason: 'clarify' }],
      questions: [
        {
          question: 1,
          position: 1,
          specialistId: 'writer',
          prompt: 'Choose?',
          options: [
            { key: 'A', text: 'Yes' },
            { key: 'B', text: 'No' },
          ],
        },
      ],
    };
    const updatedAt = new Date().toISOString().replace(/\.\d{3}Z$/u, 'Z');
    const answer = body.replace('[ ] 1A', '[x] 1A');
    const event = await fixture.seedDelivery({
      binding,
      body: answer,
      commentId,
      authorId: 333,
      senderId: 123,
      userType: 'Bot',
      senderType: 'User',
      action: 'edited',
      updatedAt,
    });
    return { binding, body, scope, registration, answer, event, updatedAt };
  }

  it('rejects registration if a concurrent edit was already acquired and ignored', async () => {
    const r = await raceFixture();
    const checkpoint = await fixture.store.beginInterviewRegistration(r.scope);
    const acquired = await fixture.store.loadDelivery(r.event);
    expect(
      await fixture.store.getInterviewRound({
        ...r.event,
        observationFence: acquired!.observationFence!,
      }),
    ).toBeNull();
    const [registration, ignored] = await Promise.allSettled([
      fixture.store.registerInterviewRound({ ...r.registration, ...checkpoint }),
      fixture.store.ignoreDelivery({ ...r.event, reason: 'non_command' }),
    ]);
    expect(registration.status).toBe('rejected');
    if (registration.status === 'rejected')
      expect(registration.reason).toMatchObject({ reason: 'conflict' });
    expect(ignored.status).toBe('fulfilled');
    const retained = await fixture.postgres.admin.query(
      `SELECT id FROM ${fixture.table('planner_interviews')} WHERE tenant_id=$1`,
      [r.binding.tenantId],
    );
    expect(retained.rowCount).toBe(0);
    // A new checkpoint is scoped to this comment, and a new live verification
    // may safely register its then-current baseline.
    const fresh = await fixture.store.beginInterviewRegistration(r.scope);
    expect(fresh.registrationFence).not.toBe(checkpoint.registrationFence);
    expect(
      await fixture.store.registerInterviewRound({
        ...r.registration,
        ...fresh,
        verifiedAt: new Date().toISOString(),
      }),
    ).toHaveProperty('roundId');
  }, 30_000);

  it('refuses stale ignore after a concurrent seal and routes the edit to live authorization', async () => {
    const r = await raceFixture();
    const acquired = await fixture.store.loadDelivery(r.event);
    expect(
      await fixture.store.getInterviewRound({
        ...r.event,
        observationFence: acquired!.observationFence!,
      }),
    ).toBeNull();
    // A stale lookup for a command-shaped edit must likewise not produce a
    // command receipt if registration wins before its decision transaction.
    const command = await fixture.seedDelivery({
      binding: r.binding,
      body: '/answer 1A',
      commentId: r.scope.commentId,
      authorId: 333,
      senderId: 333,
      userType: 'User',
      senderType: 'User',
      action: 'edited',
      updatedAt: r.updatedAt,
    });
    const commandAcquired = await fixture.store.loadDelivery(command);
    expect(
      await fixture.store.getInterviewRound({
        ...command,
        observationFence: commandAcquired!.observationFence!,
      }),
    ).toBeNull();
    // This checkpoint follows acquisition; the still-unfinished handler must not
    // acknowledge its stale null lookup once the registration wins the lock.
    const checkpoint = await fixture.store.beginInterviewRegistration(r.scope);
    const gate = await fixture.postgres.admin.connect();
    let registrationPromise: ReturnType<typeof fixture.store.registerInterviewRound> | undefined;
    let ignorePromise: ReturnType<typeof fixture.store.ignoreDelivery> | undefined;
    try {
      await gate.query('BEGIN');
      const key = `planner-session:${r.binding.tenantId}:${r.binding.repositoryId}:7`;
      await gate.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key]);
      const gatePid = Number(
        (await gate.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid,
      );
      const waiters = async () =>
        Number(
          (
            await fixture.postgres.admin.query<{ n: number }>(
              `SELECT count(*)::int AS n FROM pg_locks held JOIN pg_locks waiting ON waiting.locktype=held.locktype AND waiting.classid=held.classid AND waiting.objid=held.objid AND waiting.objsubid=held.objsubid WHERE held.pid=$1 AND held.locktype='advisory' AND held.granted AND NOT waiting.granted`,
              [gatePid],
            )
          ).rows[0]!.n,
        );
      registrationPromise = fixture.store.registerInterviewRound({
        ...r.registration,
        ...checkpoint,
      });
      void registrationPromise.catch(() => undefined);
      await vi.waitFor(async () => expect(await waiters()).toBeGreaterThanOrEqual(1), {
        interval: 5,
        timeout: 500,
      });
      ignorePromise = fixture.store.ignoreDelivery({ ...r.event, reason: 'non_command' });
      // Attach a rejection handler while the operation waits behind the gate.
      void ignorePromise.catch(() => undefined);
      await vi.waitFor(async () => expect(await waiters()).toBeGreaterThanOrEqual(2), {
        interval: 5,
        timeout: 500,
      });
      await gate.query('COMMIT');
      const round = await registrationPromise;
      await expect(ignorePromise).rejects.toMatchObject({ reason: 'conflict' });
      const ignored = await fixture.postgres.admin.query(
        `SELECT id FROM ${fixture.table('planner_ignored_deliveries')} WHERE tenant_id=$1 AND reference_id=$2`,
        [r.binding.tenantId, r.event.referenceId],
      );
      expect(ignored.rowCount).toBe(0);
      const draft = await fixture.store.getDraft(r.scope);
      const commandInput = fixture.decision(command, draft!, { command: 'help' });
      await expect(
        fixture.store.recordDecision({
          ...commandInput,
          observationFence: commandAcquired!.observationFence!,
        }),
      ).rejects.toMatchObject({ reason: 'conflict' });
      const attempts = await fixture.postgres.admin.query(
        `SELECT id FROM ${fixture.table('planner_attempts')} WHERE tenant_id=$1`,
        [r.binding.tenantId],
      );
      expect(attempts.rowCount).toBe(0);
      const next = await fixture.store.loadDelivery(r.event);
      expect(
        await fixture.store.getInterviewRound({
          ...r.event,
          observationFence: next!.observationFence!,
        }),
      ).toMatchObject({ roundId: round.roundId });
      const decision = await fixture.store.recordInterviewDecision({
        tenantId: r.binding.tenantId,
        referenceId: r.event.referenceId,
        observationFence: next!.observationFence!,
        actorId: 123,
        actorLogin: 'fixture-author',
        permission: 'write',
        permissionSource: 'github_live',
        permissionCheckedAt: new Date().toISOString(),
        liveReadConfirmed: true,
        liveScopeMatches: true,
        liveActorIsBot: true,
        liveCommentHash: plannerHash(r.answer),
        liveAppId: r.binding.githubAppId,
        liveActorId: 333,
        liveUpdatedAt: r.updatedAt,
      });
      expect(decision.outcome).toBe('accepted');
      const answers = await fixture.postgres.admin.query(
        `SELECT option_key FROM ${fixture.table('planner_interview_answers')} WHERE tenant_id=$1`,
        [r.binding.tenantId],
      );
      expect(answers.rows).toEqual([{ option_key: 'A' }]);
    } finally {
      await gate.query('ROLLBACK').catch(() => undefined);
      gate.release();
      await Promise.allSettled([registrationPromise, ignorePromise].filter((p) => p !== undefined));
    }
  }, 30_000);

  it('does not let unrelated comment edits block a registration', async () => {
    const r = await raceFixture();
    const checkpoint = await fixture.store.beginInterviewRegistration(r.scope);
    const other = await fixture.seedDelivery({
      binding: r.binding,
      body: 'unrelated',
      commentId: r.scope.commentId + 1,
      action: 'edited',
    });
    await fixture.store.loadDelivery(other);
    expect(await fixture.store.ignoreDelivery({ ...other, reason: 'non_command' })).toHaveProperty(
      'auditId',
    );
    expect(
      await fixture.store.registerInterviewRound({ ...r.registration, ...checkpoint }),
    ).toHaveProperty('roundId');
  }, 30_000);

  it('seals a verified baseline and atomically audits authorized, denied, invalid and replayed edits', async () => {
    const binding = await fixture.seedBinding();
    await fixture.store.putPreview(fixture.previewInput(binding));
    const body =
      'Round one\n- [ ] Background task\nQuestion 5: First?\n- [ ] 5A Alpha\n- [ ] 5B Beta\nQuestion 6: Second?\n- [ ] 6A Yes\n- [ ] 6B No';
    const registration = {
      tenantId: binding.tenantId,
      repositoryId: binding.repositoryId,
      issueNumber: 7,
      sessionKey: 'session-one',
      roundLimit: 3,
      roundNumber: 1,
      commentId: 9001,
      ...(await fixture.store.beginInterviewRegistration({
        tenantId: binding.tenantId,
        repositoryId: binding.repositoryId,
        issueNumber: 7,
        commentId: 9001,
      })),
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
    await expect(
      fixture.store.registerInterviewRound({
        ...registration,
        questions: registration.questions.map((q, i) => (i ? q : { ...q, prompt: 'Wrong?' })),
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    const dupBody = body.replace('Question 5: First?', 'Question 5: First?\nQuestion 5: First?');
    await expect(
      fixture.store.registerInterviewRound({
        ...registration,
        body: dupBody,
        bodyHash: plannerHash(dupBody),
        liveCommentHash: plannerHash(dupBody),
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    const hidden = body.replace('Question 5: First?', 'Question 5: First?<!-- hidden -->');
    await expect(
      fixture.store.registerInterviewRound({
        ...registration,
        body: hidden,
        bodyHash: plannerHash(hidden),
        liveCommentHash: plannerHash(hidden),
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    for (const hiddenBlock of [
      `<!--\n${body}\n-->`,
      `\`\`\`\n${body}\n\`\`\``,
      `~~~\n${body}\n~~~`,
      body
        .split('\n')
        .map((line) => `    ${line}`)
        .join('\n'),
      `${body}\n===`,
      `${body}\n=`,
      `${body}\n--`,
    ]) {
      await expect(
        fixture.store.registerInterviewRound({
          ...registration,
          body: hiddenBlock,
          bodyHash: plannerHash(hiddenBlock),
          liveCommentHash: plannerHash(hiddenBlock),
        }),
      ).rejects.toMatchObject({ reason: 'invalid_input' });
    }
    const markedOptionBody = body.replace('5A Alpha', '5A Al*pha*');
    await expect(
      fixture.store.registerInterviewRound({
        ...registration,
        body: markedOptionBody,
        bodyHash: plannerHash(markedOptionBody),
        liveCommentHash: plannerHash(markedOptionBody),
        questions: registration.questions.map((q, i) =>
          i
            ? q
            : {
                ...q,
                options: q.options.map((o) => (o.key === 'A' ? { ...o, text: 'Al*pha*' } : o)),
              },
        ),
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    await expect(
      fixture.store.registerInterviewRound({ ...registration, sessionKey: 'bad\ud800' }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    await expect(
      fixture.store.registerInterviewRound({
        ...registration,
        questions: registration.questions.map((q, i) => (i ? q : { ...q, prompt: 'bad\ud800' })),
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    const withExtras = {
      ...registration,
      questions: registration.questions.map((q) => ({
        ...q,
        extra: 'ignored',
        options: q.options.map((o) => ({ ...o, extra: 'ignored' })),
      })),
      engagements: registration.engagements.map((e) => ({ ...e, extra: 'ignored' })),
    };
    const round = await fixture.store.registerInterviewRound(withExtras);
    expect(await fixture.store.registerInterviewRound(registration)).toEqual(round);
    expect(await fixture.store.registerInterviewRound(withExtras)).toEqual(round);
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
        liveReadConfirmed: true,
        liveScopeMatches: true,
        liveActorIsBot: true,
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
    expect(
      (await edit(answer.replace('[ ] Background task', '[x] Background task'), 6)).result.outcome,
    ).toBe('invalid');
    expect(
      (
        await edit(answer, 7, 'write', {
          liveAppId: null,
          permissionSource: 'unresolved',
          permission: 'none',
        })
      ).result.outcome,
    ).toBe('stale');
    expect((await edit(answer, 8, 'write', { actorId: 456 })).result.outcome).toBe('stale');
    const unavailable = await edit(answer, 9, 'write', {
      liveReadConfirmed: false,
      permissionSource: 'unresolved',
      permission: 'none',
    });
    expect(unavailable.result.outcome).toBe('unavailable');
    // One acquisition cannot be upgraded, but a redelivery gets a new fence and fresh permission.
    expect(
      await fixture.store.recordInterviewDecision({
        ...unavailable.input,
        permission: 'write',
        permissionSource: 'github_live',
      }),
    ).toEqual(unavailable.result);
    const retry = await fixture.store.loadDelivery(unavailable.input);
    const retryInput = {
      ...unavailable.input,
      observationFence: retry!.observationFence!,
      liveReadConfirmed: true,
      permission: 'write' as const,
      permissionSource: 'github_live' as const,
      permissionCheckedAt: new Date().toISOString(),
    };
    const retried = await fixture.store.recordInterviewDecision(retryInput);
    expect(retried.outcome).toBe('accepted');
    expect(await fixture.store.recordInterviewDecision(retryInput)).toEqual(retried);
    const delayed = await edit(answer, 10, 'write', {
      permissionSource: 'unresolved',
      permission: 'none',
    });
    expect(delayed.result.outcome).toBe('unavailable');
    expect((await edit(answer + '\nchanged', 11)).result.outcome).toBe('invalid');
    const delayedFence = await fixture.store.loadDelivery(delayed.input);
    const staleRetry = await fixture.store.recordInterviewDecision({
      ...delayed.input,
      observationFence: delayedFence!.observationFence!,
      permission: 'write',
      permissionSource: 'github_live',
      permissionCheckedAt: new Date().toISOString(),
    });
    expect(staleRetry.outcome).toBe('stale');
    const pending = await fixture.seedDelivery({
      binding,
      body: answer,
      commentId: 9001,
      authorId: 333,
      senderId: 123,
      userType: 'Bot',
      senderType: 'User',
      action: 'edited',
      updatedAt: time(12),
    });
    const acquired = await fixture.store.loadDelivery(pending);
    const superseding = await fixture.store.loadDelivery(pending);
    expect(acquired?.observationFence).not.toBe(superseding?.observationFence);
    await expect(
      fixture.store.recordInterviewDecision({
        ...first.input,
        referenceId: pending.referenceId,
        observationFence: acquired!.observationFence!,
        liveUpdatedAt: time(12),
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await fixture.postgres.admin.query(
      `INSERT INTO ${fixture.table('planner_interview_completions')} (tenant_id,interview_id) SELECT tenant_id,id FROM ${fixture.table('planner_interviews')} WHERE tenant_id=$1`,
      [binding.tenantId],
    );
    expect((await edit(answer, 13)).result.outcome).toBe('stale');
    const rows = await fixture.postgres.admin.query(
      `SELECT outcome,count(*)::int AS count FROM ${fixture.table('planner_interview_observations')} WHERE tenant_id=$1 GROUP BY outcome`,
      [binding.tenantId],
    );
    expect(Object.fromEntries(rows.rows.map((r) => [r.outcome, r.count]))).toEqual({
      accepted: 2,
      denied: 1,
      invalid: 5,
      stale: 6,
      unavailable: 2,
    });
    const answers = await fixture.postgres.admin.query(
      `SELECT option_key FROM ${fixture.table('planner_interview_answers')} WHERE tenant_id=$1 ORDER BY option_key`,
      [binding.tenantId],
    );
    expect(answers.rows.map((r) => r.option_key)).toEqual(['A', 'A', 'B', 'B']);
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
