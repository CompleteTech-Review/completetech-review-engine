import { describe, expect, it } from 'vitest';
import { createPlanningInterviewModel } from '../src/planning-interview.js';
import {
  deliverPlanningOpening,
  type PlanningOpeningRecorder,
  type PlanningOpeningScope,
} from '../src/planning-opening-delivery.js';

const scope: PlanningOpeningScope = {
  tenantId: 'tenant-a',
  repositoryId: 'repo-a',
  sessionKey: 'shared-session',
};
const answers = {
  'what-to-build': 'A safer release dashboard',
  'intended-users': 'Release engineers',
  'existing-decisions': 'Keep approvals explicit',
};

function setup(roundLimit = 3) {
  const model = createPlanningInterviewModel();
  model.startSession(scope, roundLimit);
  model.engageSpecialist(scope, {
    specialistId: 'security',
    reason: 'Review access boundaries',
  });
  model.engageSpecialist(scope, {
    specialistId: 'reliability',
    reason: 'Review recovery behavior',
  });
  return model;
}

function recorder() {
  const comments = new Map<string, string>();
  const key = (target: PlanningOpeningScope) =>
    JSON.stringify([target.tenantId, target.repositoryId, target.sessionKey]);
  const calls = { reads: 0, creates: 0 };
  return {
    calls,
    comments,
    recorder: {
      async read(target: PlanningOpeningScope) {
        calls.reads++;
        return comments.get(key(target));
      },
      async create(target: PlanningOpeningScope, body: string) {
        calls.creates++;
        comments.set(key(target), body);
      },
    } satisfies PlanningOpeningRecorder,
  };
}

describe('deliverPlanningOpening', () => {
  it('composes structured scope and planned duration from one real session', async () => {
    const model = setup();
    const local = recorder();
    const result = await deliverPlanningOpening({
      model,
      scope,
      answers,
      plannedInterviewMinutes: 16,
      recorder: local.recorder,
    });
    expect(result).toMatchObject({ status: 'delivered', interviewMinutes: 16, planningUnits: 2 });
    if (result.status !== 'delivered') throw new Error('expected delivery');
    expect(result.comment).toContain('**Round limit:** 3');
    expect(result.comment).toContain('**Engaged specialists:**');
    expect(result.comment).toContain('- security: Review access boundaries');
    expect(result.comment).toContain('- reliability: Review recovery behavior');
    expect(result.comment).toContain('Planned interview: 16 minutes. Quote: 2 planning units.');
    expect(result.comment).toContain(
      'The quote includes specialist rounds, one verifier pass and one approved write.',
    );
    expect(result.comment).not.toContain('rounds. Quote: 3');
    expect(local.calls.creates).toBe(1);
    expect(
      local.comments.get(JSON.stringify([scope.tenantId, scope.repositoryId, scope.sessionKey])),
    ).toBe(result.comment);
  });

  it('reuses an identical recorded opening on replay without creating a duplicate', async () => {
    const model = setup();
    const local = recorder();
    const input = { model, scope, answers, plannedInterviewMinutes: 15, recorder: local.recorder };
    const first = await deliverPlanningOpening(input);
    const replay = await deliverPlanningOpening(input);
    expect(first.status).toBe('delivered');
    expect(replay).toMatchObject({ status: 'reused', interviewMinutes: 15, planningUnits: 1 });
    expect(local.calls.creates).toBe(1);
  });

  it('does not duplicate an opening when a different comment is already recorded', async () => {
    const model = setup();
    const local = recorder();
    local.comments.set(
      JSON.stringify([scope.tenantId, scope.repositoryId, scope.sessionKey]),
      'Other opening',
    );
    const result = await deliverPlanningOpening({
      model,
      scope,
      answers,
      plannedInterviewMinutes: 30,
      recorder: local.recorder,
    });
    expect(result).toMatchObject({ status: 'unresolved', reason: 'different-comment' });
    expect(local.calls.creates).toBe(0);
  });

  it('returns unresolved when create acknowledgment is lost but matching readback succeeds', async () => {
    const model = setup();
    const local = recorder();
    const lostAck: PlanningOpeningRecorder = {
      read: local.recorder.read,
      async create(target, body) {
        await local.recorder.create(target, body);
        throw new Error('acknowledgment lost');
      },
    };
    const result = await deliverPlanningOpening({
      model,
      scope,
      answers,
      plannedInterviewMinutes: 31,
      recorder: lostAck,
    });
    expect(result).toMatchObject({ status: 'delivered', interviewMinutes: 31, planningUnits: 3 });
    expect(local.calls.creates).toBe(1);
  });

  it('returns unresolved when post-write readback cannot verify the comment', async () => {
    const model = setup();
    const local = recorder();
    const unavailableReadback: PlanningOpeningRecorder = {
      async read(target) {
        if (local.calls.creates > 0) throw new Error('read unavailable');
        return local.recorder.read(target);
      },
      create: local.recorder.create,
    };
    const result = await deliverPlanningOpening({
      model,
      scope,
      answers,
      plannedInterviewMinutes: 60,
      recorder: unavailableReadback,
    });
    expect(result).toMatchObject({ status: 'unresolved', reason: 'readback-unavailable' });
    expect(local.calls.creates).toBe(1);
  });

  it('returns unresolved when a write cannot be found on readback', async () => {
    const local = recorder();
    const noPersistence: PlanningOpeningRecorder = {
      read: local.recorder.read,
      async create() {
        local.calls.creates++;
      },
    };
    const result = await deliverPlanningOpening({
      model: setup(),
      scope,
      answers,
      plannedInterviewMinutes: 30,
      recorder: noPersistence,
    });
    expect(result).toMatchObject({ status: 'unresolved', reason: 'readback-unavailable' });
    expect(local.calls.creates).toBe(1);
  });

  it('does not treat a different post-write comment as delivery', async () => {
    const local = recorder();
    const conflictingReadback: PlanningOpeningRecorder = {
      async read(target) {
        const found = await local.recorder.read(target);
        return found === undefined && local.calls.creates > 0 ? 'Different comment' : found;
      },
      async create() {
        local.calls.creates++;
      },
    };
    const result = await deliverPlanningOpening({
      model: setup(),
      scope,
      answers,
      plannedInterviewMinutes: 31,
      recorder: conflictingReadback,
    });
    expect(result).toMatchObject({ status: 'unresolved', reason: 'different-comment' });
    expect(local.calls.creates).toBe(1);
  });

  it('renders empty engagement and unsafe prose through the established safe renderer', async () => {
    const model = createPlanningInterviewModel();
    model.startSession(scope, 1);
    const local = recorder();
    const result = await deliverPlanningOpening({
      model,
      scope,
      answers: { ...answers, 'what-to-build': '@team #841 **unsafe**\nnext' },
      plannedInterviewMinutes: 1,
      recorder: local.recorder,
    });
    expect(result.status).toBe('delivered');
    if (result.status !== 'delivered') throw new Error('expected delivery');
    expect(result.comment).toContain('**Engaged specialists:**\nNone yet.');
    expect(result.comment).toContain(
      '&#64;\u200Bteam &#35;\u200B841 &#42;&#42;unsafe&#42;&#42; next',
    );
    expect(result.comment).toContain('Planned interview: 1 minutes.');
  });

  it('keeps session identity scoped by tenant and repository when keys match', async () => {
    const model = setup();
    const otherRepository = { ...scope, repositoryId: 'repo-b' };
    const otherTenant = { ...scope, tenantId: 'tenant-b' };
    model.startSession(otherRepository, 7);
    model.startSession(otherTenant, 5);
    const local = recorder();
    const first = await deliverPlanningOpening({
      model,
      scope,
      answers,
      plannedInterviewMinutes: 15,
      recorder: local.recorder,
    });
    const second = await deliverPlanningOpening({
      model,
      scope: otherRepository,
      answers,
      plannedInterviewMinutes: 16,
      recorder: local.recorder,
    });
    const third = await deliverPlanningOpening({
      model,
      scope: otherTenant,
      answers,
      plannedInterviewMinutes: 31,
      recorder: local.recorder,
    });
    expect(first.status).toBe('delivered');
    expect(second.status).toBe('delivered');
    expect(third.status).toBe('delivered');
    expect(local.calls.creates).toBe(3);
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid planned minutes %s',
    async (minutes) => {
      await expect(
        deliverPlanningOpening({
          model: setup(),
          scope,
          answers,
          plannedInterviewMinutes: minutes,
          recorder: recorder().recorder,
        }),
      ).rejects.toThrow(RangeError);
    },
  );
});
