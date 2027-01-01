import { describe, expect, it } from 'vitest';
import {
  compareHpaScaleStepReachability,
  type HpaScaleStepSnapshot,
} from '../src/hpa-scale-step-reachability.js';

const pods = (value: number, periodSeconds = 60) =>
  ({ type: 'Pods', value, periodSeconds }) as const;
const percent = (value: number) => ({ type: 'Percent', value, periodSeconds: 60 }) as const;
const target = { apiVersion: 'apps/v1', kind: 'Deployment', name: 'worker' };
const snapshot = (overrides: Partial<HpaScaleStepSnapshot> = {}): HpaScaleStepSnapshot => ({
  complete: true,
  namespace: 'jobs',
  name: 'worker-hpa',
  target,
  file: 'deploy/hpa.yaml',
  maxReplicas: 100,
  stabilizationWindowSeconds: 0,
  selectPolicy: 'Max',
  policies: [pods(3)],
  ...overrides,
});
const objective = { initialReplicas: 2, targetReplicas: 11, periods: 3 };
const compare = (base: HpaScaleStepSnapshot, head: HpaScaleStepSnapshot, goal = objective) =>
  compareHpaScaleStepReachability({ base, head, objective: goal });

describe('compareHpaScaleStepReachability', () => {
  it('accepts equality at the deadline and reports only a new miss', () => {
    const exact = snapshot();
    const slower = snapshot({ policies: [pods(2)], file: 'new/hpa.yaml', line: 8 });
    expect(compare(exact, slower)).toMatchObject({
      validatorVersion: '1.0.0',
      evidenceLevel: 'model_inferred',
      status: 'newly-unreachable',
      namespace: 'jobs',
      name: 'worker-hpa',
      objective,
      periodSeconds: 60,
      base: { deadlineReplicas: 11, firstReachedStep: 3 },
      head: { deadlineReplicas: 8, firstReachedStep: null, file: 'new/hpa.yaml', line: 8 },
      firstLimitingStep: {
        step: 1,
        baseReplicas: 5,
        headBefore: 2,
        headReplicas: 4,
        limit: { type: 'Pods', value: 2 },
      },
    });
    for (const base of [slower, exact]) {
      const result = compare(base, exact);
      expect(result).toMatchObject({ status: 'reachable', head: { firstReachedStep: 3 } });
      expect(result).not.toHaveProperty('firstLimitingStep');
    }
    const existing = compare(slower, snapshot({ policies: [pods(1)] }));
    expect(existing.status).toBe('already-unreachable');
    expect(existing).not.toHaveProperty('firstLimitingStep');
  });

  it('rounds each percentage increment up from the current count, including tiny fractions', () => {
    const tiny = snapshot({ policies: [percent(1)] });
    expect(
      compare(tiny, tiny, { initialReplicas: 1, targetReplicas: 4, periods: 3 }),
    ).toMatchObject({
      status: 'reachable',
      head: { firstReachedStep: 3, deadlineReplicas: 4 },
    });
    // 2 -> 3 -> 5 -> 8
    expect(compare(snapshot(), snapshot({ policies: [percent(50)] }))).toMatchObject({
      status: 'newly-unreachable',
      head: { deadlineReplicas: 8 },
      firstLimitingStep: { limit: { type: 'Percent', value: 50 } },
    });
  });

  it('selects anew each step and preserves the first gap regardless of policy order', () => {
    const policies = [pods(3), percent(50)];
    // Max: 6 -> 9 -> 14 -> 21. Min: 6 -> 9 -> 12 -> 15.
    const goal = { initialReplicas: 6, targetReplicas: 16, periods: 3 };
    const run = (entries: typeof policies) =>
      compare(
        snapshot({ policies: entries }),
        snapshot({ policies: entries, selectPolicy: 'Min' }),
        goal,
      );
    const result = run(policies);
    expect(result).toMatchObject({
      status: 'newly-unreachable',
      base: { deadlineReplicas: 21 },
      head: { deadlineReplicas: 15, selectPolicy: 'Min' },
      firstLimitingStep: {
        step: 2,
        baseReplicas: 14,
        headBefore: 9,
        headReplicas: 12,
        limit: { type: 'Pods', value: 3 },
      },
    });
    expect(run([...policies].reverse())).toEqual(result);
    expect(policies).toEqual([pods(3), percent(50)]);
  });

  it('switches between Pods and Percent as the larger increment changes', () => {
    const policies = [percent(50), pods(3)];
    const base = snapshot({ policies });
    const head = snapshot({ policies, selectPolicy: 'Min' });
    // Max: 3 -> 6 -> 9 -> 14 -> 21. Min: 3 -> 5 -> 8 -> 11 -> 14.
    expect(
      compare(base, head, { initialReplicas: 3, targetReplicas: 15, periods: 4 }),
    ).toMatchObject({
      status: 'newly-unreachable',
      base: { deadlineReplicas: 21 },
      head: { deadlineReplicas: 14 },
      firstLimitingStep: { step: 1, limit: { type: 'Percent', value: 50 } },
    });
  });

  it('breaks ties consistently and suppresses temporary gaps when the head catches up', () => {
    const base = snapshot();
    const policies = [percent(100), pods(2)];
    const head = snapshot({ policies });
    const first = { ...objective, targetReplicas: 5, periods: 1 };
    const result = compare(base, head, first);
    expect(result).toMatchObject({
      status: 'newly-unreachable',
      firstLimitingStep: { limit: { type: 'Pods', value: 2 } },
    });
    expect(compare(base, snapshot({ policies: [...policies].reverse() }), first)).toEqual(result);
    const recovered = compare(base, head);
    expect(recovered.status).toBe('reachable');
    expect(recovered).not.toHaveProperty('firstLimitingStep');
  });

  it('distinguishes zero from unknown and respects both period count boundaries', () => {
    const base = snapshot({ policies: [pods(1)], maxReplicas: 1000 });
    const head = snapshot({ policies: [percent(100)] });
    const goal = { initialReplicas: 0, targetReplicas: 1000, periods: 1000 };
    expect(compare(base, head, goal)).toMatchObject({
      status: 'newly-unreachable',
      base: { firstReachedStep: 1000 },
      head: { deadlineReplicas: 0 },
    });
    expect(compare(base, head, { ...goal, periods: 0 })).toMatchObject({
      status: 'already-unreachable',
      base: { deadlineReplicas: 0 },
      head: { deadlineReplicas: 0 },
    });
  });

  it('holds disabled scaling at the initial count and recognizes a step zero fit', () => {
    const disabled = snapshot({ selectPolicy: 'Disabled' });
    expect(compare(snapshot(), disabled)).toMatchObject({
      status: 'newly-unreachable',
      head: { deadlineReplicas: 2 },
      firstLimitingStep: { step: 1, limit: { type: 'Disabled' } },
    });
    expect(compare(disabled, disabled, { ...objective, targetReplicas: 2 })).toMatchObject({
      status: 'reachable',
      head: { firstReachedStep: 0 },
    });
    expect(compare(disabled, snapshot()).status).toBe('reachable');
  });

  it('clamps each revision to its own maximum and identifies a late cap', () => {
    const base = snapshot({ maxReplicas: 11 });
    const head = snapshot({ maxReplicas: 9 });
    expect(compare(base, head)).toMatchObject({
      status: 'newly-unreachable',
      head: { deadlineReplicas: 9 },
      firstLimitingStep: {
        step: 3,
        baseReplicas: 11,
        headBefore: 8,
        headReplicas: 9,
        limit: { type: 'maxReplicas', value: 9 },
      },
    });
    expect(compare(head, base).status).toBe('reachable');
    expect(compare(base, head, { ...objective, targetReplicas: 9 }).status).toBe('reachable');
  });

  it('handles percentages above 100 and large products without wrapping before clamping', () => {
    const max = 2_147_483_647;
    const large = snapshot({ maxReplicas: max, policies: [percent(max)] });
    expect(
      compare(large, large, { initialReplicas: max - 1, targetReplicas: max, periods: 1 }),
    ).toMatchObject({ status: 'reachable', head: { deadlineReplicas: max } });
  });

  it.each([
    { complete: false },
    { target: null },
    { maxReplicas: undefined },
    { file: 'x'.repeat(1025) },
    { policies: undefined },
    { policies: [pods(2_147_483_648)] },
    { complete: true, selectPolicy: 'Disabled', policies: [pods(1, 30)] },
    { namespace: 'other' },
    { name: 'another-hpa' },
    { target: { ...target, name: 'other' } },
    { target: { ...target, kind: 'StatefulSet' } },
    { target: { ...target, apiVersion: 'apps/v2' } },
    { file: ' ' },
    { line: 0 },
    { stabilizationWindowSeconds: 1 },
    { stabilizationWindowSeconds: undefined },
    { selectPolicy: undefined },
    { selectPolicy: 'Average' },
    { maxReplicas: 1 },
    { maxReplicas: 2_147_483_648 },
    { policies: [] },
    { policies: [pods(3, 30)] },
    { policies: [pods(3, 30), percent(50)] },
    { policies: [pods(3, 1801)] },
    { policies: [pods(3, 0)] },
    { policies: [percent(0)] },
    { policies: [pods(1.5)] },
    { policies: [null] },
    { policies: [{ ...pods(2), type: 'Other' }] },
    { policies: Array(101).fill(pods(1)) },
  ])('refuses an incomplete, invalid or incomparable snapshot on either side (%#)', (fields) => {
    const invalid = { ...snapshot(), ...fields } as HpaScaleStepSnapshot;
    for (const result of [compare(invalid, snapshot()), compare(snapshot(), invalid)]) {
      expect(result).toMatchObject({ status: 'inconclusive', evidenceLevel: 'model_inferred' });
      expect(result).not.toHaveProperty('firstLimitingStep');
      expect(result).not.toHaveProperty('head');
    }
  });

  it.each([
    { initialReplicas: null },
    { initialReplicas: undefined },
    { initialReplicas: -1 },
    { targetReplicas: 1.5 },
    { targetReplicas: 0 },
    { periods: -1 },
    { periods: 1.5 },
    { periods: 1001 },
    { periods: Infinity },
  ])('does not guess or truncate invalid objectives (%#)', (fields) => {
    const goal = { ...objective, ...fields } as typeof objective;
    expect(compare(snapshot(), snapshot(), goal).status).toBe('inconclusive');
  });
});
