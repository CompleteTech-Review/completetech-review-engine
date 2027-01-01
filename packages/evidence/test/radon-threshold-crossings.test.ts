import { describe, expect, it } from 'vitest';
import {
  compareRadonThresholdCrossings,
  type RadonThresholdComparisonInput,
} from '../src/radon-threshold-crossings.js';

const fn = (name: string, complexity: number, line = 4) => ({
  name,
  line,
  column: 2,
  endLine: line + 2,
  endColumn: 1,
  complexity,
});
const ref = (path: string, line: number, name: string) => ({
  path,
  name,
  line,
  column: 2,
  endLine: line + 2,
  endColumn: 1,
});
const input = (
  overrides: Partial<RadonThresholdComparisonInput> = {},
): RadonThresholdComparisonInput => ({
  before: {
    radonVersion: '6.0.1',
    threshold: 5,
    reviewedFiles: ['src/a.py'],
    changedFiles: [],
    reports: [
      {
        path: 'src/a.py',
        status: 'measured',
        observations: [fn('grow', 3), fn('same', 8, 10), fn('recover', 9, 20), fn('equal', 5, 30)],
      },
    ],
  },
  after: {
    radonVersion: '6.0.1',
    threshold: 5,
    reviewedFiles: ['src/a.py'],
    changedFiles: [{ path: 'src/a.py', lines: [{ start: 5, end: 5 }] }],
    reports: [
      {
        path: 'src/a.py',
        status: 'measured',
        observations: [fn('grow', 7), fn('same', 10, 10), fn('recover', 4, 20), fn('equal', 5, 30)],
      },
    ],
  },
  associations: [
    { before: ref('src/a.py', 4, 'grow'), after: ref('src/a.py', 4, 'grow') },
    { before: ref('src/a.py', 10, 'same'), after: ref('src/a.py', 10, 'same') },
    { before: ref('src/a.py', 20, 'recover'), after: ref('src/a.py', 20, 'recover') },
    { before: ref('src/a.py', 30, 'equal'), after: ref('src/a.py', 30, 'equal') },
  ],
  ...overrides,
});

describe('Radon threshold crossing comparison', () => {
  it('compares scores including below-threshold baselines and classifies equality, persistence and recovery', () => {
    const result = compareRadonThresholdCrossings(input());
    expect(result.status).toBe('comparable');
    expect(
      result.comparisons.map(({ classification, before, after }) => [
        classification,
        before.complexity,
        after.complexity,
      ]),
    ).toEqual([
      ['newly_excessive', 3, 7],
      ['persistent', 8, 10],
      ['recovered', 9, 4],
      ['within_threshold', 5, 5],
    ]);
    expect(result.comparisons[0]).toMatchObject({ after: { change: 'changed_line' } });
  });

  it('keeps unmatched functions, moved functions, and parse failures separate', () => {
    const base = input();
    const after = {
      ...base.after,
      reviewedFiles: ['src/a.py', 'src/b.py'],
      reports: [
        { path: 'src/a.py', status: 'measured' as const, observations: [fn('moved', 9, 40)] },
        { path: 'src/b.py', status: 'parsing_error' as const, error: 'raw parser detail' },
      ],
    };
    const before = {
      ...base.before,
      reports: [
        { path: 'src/a.py', status: 'measured' as const, observations: [fn('old', 8, 40)] },
      ],
    };
    const result = compareRadonThresholdCrossings({ before, after, associations: [] });
    expect(result).toMatchObject({
      status: 'comparable',
      comparisons: [],
      unmeasured: { before: [], after: ['src/b.py'] },
    });
    expect(result.unmatched.before).toMatchObject([
      { path: 'src/a.py', name: 'old', complexity: 8 },
    ]);
    expect(result.unmatched.after).toMatchObject([
      { path: 'src/a.py', name: 'moved', complexity: 9 },
    ]);
    expect(JSON.stringify(result)).not.toContain('raw parser detail');
  });

  it('returns an incompatible result when tool versions or thresholds differ', () => {
    expect(
      compareRadonThresholdCrossings(input({ after: { ...input().after, threshold: 6 } })).status,
    ).toBe('incompatible');
    expect(
      compareRadonThresholdCrossings(input({ after: { ...input().after, radonVersion: '6.0.2' } }))
        .status,
    ).toBe('incompatible');
  });

  it('requires unique, exact, one-to-one associations', () => {
    const base = input();
    expect(() =>
      compareRadonThresholdCrossings({
        ...base,
        associations: [base.associations[0]!, base.associations[0]!],
      }),
    ).toThrow();
    expect(() =>
      compareRadonThresholdCrossings({
        ...base,
        associations: [
          { ...base.associations[0]!, before: { ...base.associations[0]!.before, line: 5 } },
        ],
      }),
    ).toThrow();
  });

  it('associates duplicate method names only by their exact coordinates', () => {
    const duplicate = (score: number) => ({
      ...input().before,
      reports: [
        {
          path: 'src/a.py',
          status: 'measured' as const,
          observations: [fn('method', score, 4), fn('method', score + 1, 14)],
        },
      ],
    });
    const result = compareRadonThresholdCrossings({
      before: duplicate(2),
      after: { ...duplicate(4), changedFiles: [] },
      associations: [
        { before: ref('src/a.py', 4, 'method'), after: ref('src/a.py', 4, 'method') },
        { before: ref('src/a.py', 14, 'method'), after: ref('src/a.py', 14, 'method') },
      ],
    });
    expect(result.comparisons.map(({ before }) => before.line)).toEqual([4, 14]);
  });
});
