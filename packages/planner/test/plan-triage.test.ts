import { describe, expect, it } from 'vitest';
import { calculatePlanTriage, type ProposedItem } from '../src/plan-triage.js';

const item = (
  key: string,
  duration: number | undefined,
  blockedBy: string[] = [],
): ProposedItem => ({
  key,
  priority: 'P2',
  readiness: 'Ready',
  size: 'M',
  blockedBy,
  duration,
});

describe('proposed plan triage', () => {
  it('preserves caller proposals and computes a branched dependency chain', () => {
    const items: ProposedItem[] = [
      item('finish', 1, ['short', 'long']),
      item('short', 2, ['start']),
      {
        ...item('long', 5, ['start']),
        priority: 'P1',
        readiness: 'Blocked',
        readinessNote: 'Waiting',
      },
      item('start', 3),
    ];
    const copy = structuredClone(items);
    expect(calculatePlanTriage(items)).toEqual({
      items: [...items].sort((a, b) => a.key.localeCompare(b.key)),
      criticalPath: { status: 'complete', duration: 9, path: ['start', 'long', 'finish'] },
    });
    expect(items).toEqual(copy);
  });

  it('breaks equal paths deterministically and includes zero-duration milestones', () => {
    const items = [item('z', 2), item('a', 2), item('end', 0, ['z', 'a'])];
    const expected = { status: 'complete', duration: 2, path: ['a', 'end'] };
    expect(calculatePlanTriage(items).criticalPath).toEqual(expected);
    expect(calculatePlanTriage([...items].reverse()).criticalPath).toEqual(expected);
    expect(calculatePlanTriage([item('milestone', 0)]).criticalPath).toEqual({
      status: 'complete',
      duration: 0,
      path: ['milestone'],
    });
    expect(calculatePlanTriage([]).criticalPath).toEqual({
      status: 'complete',
      duration: 0,
      path: [],
    });
  });

  it('compares full paths when a tied blocker path is a prefix of another', () => {
    for (const blockers of [
      ['a', 'b'],
      ['b', 'a'],
    ]) {
      const items = [item('a', 1), item('b', 0, ['a']), item('z', 1, blockers)];
      expect(calculatePlanTriage(items).criticalPath).toEqual({
        status: 'complete',
        duration: 2,
        path: ['a', 'b', 'z'],
      });
    }
  });

  it('reports all missing durations without presenting an estimated path', () => {
    expect(
      calculatePlanTriage([item('b', undefined, ['a']), item('a', undefined)]).criticalPath,
    ).toEqual({
      status: 'incomplete',
      missingDurations: ['a', 'b'],
    });
  });

  it('rejects missing blockers, cycles, duplicate keys and invalid durations', () => {
    for (const items of [
      [item('a', 1, ['missing'])],
      [item('a', 1, ['a'])],
      [item('a', 1, ['b']), item('b', 1, ['a'])],
      [item('a', 1), item('a', 2)],
      [item('a', -1)],
      [item('a', NaN)],
      [item('a', Infinity)],
      [item('a', 1.5)],
      [item('a', Number.MAX_SAFE_INTEGER), item('b', 1, ['a'])],
      [item('a', undefined, ['missing'])],
    ])
      expect(() => calculatePlanTriage(items)).toThrow();
  });

  it('requires priority and readiness and a nonblank reason for non-Ready items', () => {
    for (const invalid of [
      { ...item('a', 1), priority: undefined },
      { ...item('a', 1), readiness: undefined },
      { ...item('a', 1), size: undefined },
      { ...item('a', 1), readiness: 'Blocked' },
      { ...item('a', 1), readiness: 'Needs input', readinessNote: '  ' },
      { ...item('a', 1), priority: 'P4' },
    ])
      expect(() => calculatePlanTriage([invalid as ProposedItem])).toThrow();
    expect(
      calculatePlanTriage([
        { ...item('a', 0), readiness: 'Needs input', readinessNote: 'Decision pending' },
      ]).items[0]?.readinessNote,
    ).toBe('Decision pending');
  });
});
