import { describe, expect, it } from 'vitest';
import { reconcileRadonComplexityRanks } from '../src/radon-rank-reconciliation.js';

const observation = (name: string, complexity: number, line = 4, path = 'src/a.py') => ({
  path,
  name,
  line,
  column: 2,
  endLine: line + 2,
  endColumn: 1,
  complexity,
});
const rank = (item: ReturnType<typeof observation>, suppliedRank: string) => ({
  ...item,
  rank: suppliedRank,
});
const table = {
  revision: 'policy-r7',
  bands: [
    { rank: 'low', min: 0, max: 5 },
    { rank: 'moderate', min: 6, max: 10 },
    { rank: 'high', min: 11 },
  ],
};

describe('reconcileRadonComplexityRanks', () => {
  it('reports contradictions by file, qualified identity and location with inclusive band edges', () => {
    const result = reconcileRadonComplexityRanks({
      observations: [observation('Worker.run', 5), observation('Worker.run', 6, 9)],
      suppliedRanks: [
        rank(observation('Worker.run', 5), 'low'),
        rank(observation('Worker.run', 6, 9), 'low'),
      ],
      rankTable: table,
    });
    expect(result).toMatchObject({
      rankTableRevision: 'policy-r7',
      evidenceLevel: 'static_tool',
      contradictions: [
        { identity: 'Worker.run', line: 9, suppliedRank: 'low', computedRank: 'moderate' },
      ],
      absentRanks: [],
      ambiguousMatches: [],
    });
  });

  it('matches reordered nested observations and keeps equal method names in separate classes distinct', () => {
    const outer = observation('Alpha.Worker.run', 2, 4);
    const inner = observation('Outer.run.inner', 8, 8);
    const other = observation('Beta.Worker.run', 12, 4, 'src/b.py');
    const result = reconcileRadonComplexityRanks({
      observations: [outer, inner, other],
      suppliedRanks: [rank(other, 'high'), rank(inner, 'moderate'), rank(outer, 'low')],
      rankTable: table,
    });
    expect(result.contradictions).toEqual([]);
    expect(result.absentRanks).toEqual([]);
    expect(result.ambiguousMatches).toEqual([]);
  });

  it('separates absent claims, ambiguous duplicate matches, and unmatched supplied ranks', () => {
    const first = observation('run', 3);
    const second = observation('run', 3, 5);
    const result = reconcileRadonComplexityRanks({
      observations: [first, second],
      suppliedRanks: [
        rank(first, 'low'),
        rank(first, 'high'),
        rank(observation('orphan', 2, 20), 'low'),
      ],
      rankTable: table,
    });
    expect(result.contradictions).toEqual([]);
    expect(result.absentRanks).toMatchObject([
      { identity: 'run', line: 5, reason: 'missing-rank' },
    ]);
    expect(result.ambiguousMatches).toMatchObject([
      { identity: 'orphan', line: 20, reason: 'unmatched-rank' },
      { identity: 'run', line: 4, reason: 'multiple-ranks' },
    ]);
  });

  it('marks overlap as ambiguous and uncovered numeric values as absent', () => {
    const result = reconcileRadonComplexityRanks({
      observations: [observation('overlap', 5), observation('gap', 12, 9)],
      suppliedRanks: [
        rank(observation('overlap', 5), 'low'),
        rank(observation('gap', 12, 9), 'high'),
      ],
      rankTable: {
        revision: 'r8',
        bands: [
          { rank: 'low', min: 0, max: 5 },
          { rank: 'high', min: 5, max: 10 },
        ],
      },
    });
    expect(result.contradictions).toEqual([]);
    expect(result.absentRanks).toMatchObject([{ identity: 'gap', reason: 'uncovered-complexity' }]);
    expect(result.ambiguousMatches).toMatchObject([
      { identity: 'overlap', reason: 'overlapping-bands' },
    ]);
  });

  it('rejects malformed, oversized, duplicate and unsafe inputs', () => {
    const good = {
      observations: [observation('run', 3)],
      suppliedRanks: [rank(observation('run', 3), 'low')],
      rankTable: table,
    };
    expect(() =>
      reconcileRadonComplexityRanks({ ...good, rankTable: { ...table, revision: '' } }),
    ).toThrow();
    expect(() =>
      reconcileRadonComplexityRanks({
        ...good,
        rankTable: { ...table, bands: [{ rank: 'low', min: 0, max: -1 }] },
      }),
    ).toThrow();
    expect(() =>
      reconcileRadonComplexityRanks({
        ...good,
        observations: [observation('run', 3), observation('run', 3)],
      }),
    ).toThrow();
    expect(() =>
      reconcileRadonComplexityRanks({
        ...good,
        observations: [observation('run', Number.MAX_SAFE_INTEGER)],
      }),
    ).toThrow();
  });
});
