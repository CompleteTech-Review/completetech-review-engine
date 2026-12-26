import { describe, expect, it } from 'vitest';
import { projectResultHistory } from '../src/result-history.js';

const a = 'a'.repeat(40);
const b = 'b'.repeat(40);
const old = { id: 'old', agentId: 'security', headSha: a, outcome: 'blocking' as const };
const current = { id: 'new', agentId: 'security', headSha: b, outcome: 'non_blocking' as const };

describe('result history projection', () => {
  it('retains old results as stale without letting them affect the current conclusion', () => {
    const results = [old, current];
    expect(projectResultHistory({ headSha: b, requiredAgents: ['security'], results })).toEqual({
      history: [
        { ...old, stale: true },
        { ...current, stale: false },
      ],
      conclusion: 'non_blocking',
    });
    expect(results).toEqual([old, current]);
  });

  it('does not treat stale success as current work, including after a late old result', () => {
    expect(
      projectResultHistory({ headSha: b, requiredAgents: ['security'], results: [old] }),
    ).toMatchObject({ history: [{ stale: true }], conclusion: 'incomplete' });
    expect(
      projectResultHistory({ headSha: b, requiredAgents: ['security'], results: [current, old] })
        .conclusion,
    ).toBe('non_blocking');
  });

  it('retains a late stale result beyond 10,000 records without changing the conclusion', () => {
    const staleResults = Array.from({ length: 9999 }, (_, i) => ({ ...old, id: `old-${i}` }));
    const results = [current, ...staleResults];
    const before = projectResultHistory({ headSha: b, requiredAgents: ['security'], results });
    const late = { ...old, id: 'late' };
    const after = projectResultHistory({
      headSha: b,
      requiredAgents: ['security'],
      results: [...results, late],
    });

    expect(after.history).toEqual([...before.history, { ...late, stale: true }]);
    expect(before.conclusion).toBe('non_blocking');
    expect(after.conclusion).toBe(before.conclusion);
  });

  it('keeps incomplete required work non-passing and includes current blockers', () => {
    expect(
      projectResultHistory({
        headSha: b,
        requiredAgents: ['security', 'quality'],
        results: [current],
      }).conclusion,
    ).toBe('incomplete');
    expect(
      projectResultHistory({
        headSha: b,
        requiredAgents: ['security'],
        results: [{ ...current, outcome: 'blocking' }],
      }).conclusion,
    ).toBe('blocking');
    expect(
      projectResultHistory({
        headSha: b,
        requiredAgents: ['security'],
        results: [{ ...current, outcome: 'incomplete' }],
      }).conclusion,
    ).toBe('incomplete');
  });

  it('rejects invalid or ambiguous snapshots', () => {
    for (const input of [
      { headSha: 'bad', requiredAgents: ['security'], results: [old] },
      { headSha: b, requiredAgents: [], results: [old] },
      { headSha: b, requiredAgents: ['security', 'security'], results: [old] },
      { headSha: b, requiredAgents: ['security'], results: [old, old] },
      { headSha: b, requiredAgents: ['security'], results: [current, { ...current, id: 'other' }] },
      { headSha: b, requiredAgents: ['security'], results: [{ ...current, outcome: 'unknown' }] },
    ])
      expect(() =>
        projectResultHistory(input as Parameters<typeof projectResultHistory>[0]),
      ).toThrow();
  });
});
