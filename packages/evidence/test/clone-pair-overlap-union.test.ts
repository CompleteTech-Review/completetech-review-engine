import { describe, expect, it } from 'vitest';
import {
  CLONE_BLOCK_MAX_PAIRS,
  type CloneBlock,
  type CloneBlockDiagnostic,
} from '../src/clone-block-evidence.js';
import { summarizeCloneChangedLineCoverage } from '../src/clone-changed-line-coverage.js';
import { compareClonePairOverlapUnion } from '../src/clone-pair-overlap-union.js';
import { correlateJscpdReportPairs } from '../src/jscpd-report-pairs.js';

const tool = { name: 'jscpd', version: '1.0', tier: 0 } as const;
const block = (path: string, start: number, end = start) => ({ path, start, end });
const pair = (first: CloneBlock, second: CloneBlock): CloneBlockDiagnostic => ({
  code: 'duplicate-block',
  first: { ...first, overlapsChangedLines: true },
  second: { ...second, overlapsChangedLines: false },
});
const snapshot = (...diagnostics: CloneBlockDiagnostic[]) => ({
  complete: true,
  tool,
  source: 'static_tool' as const,
  evidenceLevel: 'static_tool' as const,
  diagnostics,
});
const ab = pair(block('a', 1, 10), block('b', 11, 20));
const compare = compareClonePairOverlapUnion;

describe('unique duplicated lines per retained file pair', () => {
  it('uses both full adapter spans while changed-line coverage still counts each changed line once', () => {
    const changes = [{ path: 'a', lines: [{ start: 5, end: 5 }] }];
    const projection = correlateJscpdReportPairs(
      {
        duplicates: ['c', 'b'].map((name) => ({
          firstFile: { name, start: 40, end: 44 },
          secondFile: { name: './a', start: 2, end: 9 },
          fragment: 'omit',
        })),
      },
      '/project',
      changes,
      { toolName: 'jscpd', toolVersion: '1.0', tier: 0 },
      'executed',
    );
    const base = snapshot(pair(block('a', 1, 2), block('c', 1, 5)), ab);
    const result = compare(base, { complete: true, ...projection });
    expect(result).toMatchObject({
      status: 'complete',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool,
      pairs: [
        {
          first: { path: 'a', baseLines: 10, headLines: 8, change: -2 },
          second: { path: 'b', baseLines: 10, headLines: 5, change: -5 },
        },
        {
          first: { path: 'a', baseLines: 2, headLines: 8, change: 6 },
          second: { path: 'c', baseLines: 5, headLines: 5, change: 0 },
        },
      ],
      sameFile: [],
    });
    expect(summarizeCloneChangedLineCoverage(projection, changes).totalChangedLines).toBe(1);
  });

  it('unions nested, overlapping, touching and disjoint intervals independently and retains real examples', () => {
    const base = snapshot(ab, pair(block('b', 15, 22), block('a', 3, 8)));
    const head = snapshot(
      pair(block('b', 30, 33), block('./a', 10, 16)),
      pair(block('a', 2, 4), block('b', 30, 31)),
      pair(block('a', 17), block('b', 37)),
      pair(block('a', 1, 12), block('b', 31, 35)),
      pair(block('a', 24), block('b', 36)),
    );
    const result = compare(base, head);
    expect(result.pairs).toEqual([
      {
        first: { path: 'a', baseLines: 10, headLines: 18, change: 8 },
        second: { path: 'b', baseLines: 12, headLines: 8, change: -4 },
        baseExample: { first: block('a', 1, 10), second: block('b', 11, 20) },
        headExample: { first: block('a', 1, 12), second: block('b', 31, 35) },
      },
    ]);
    const mirrors = head.diagnostics.map(({ first, second }) => pair(second, first));
    expect(
      compare(
        snapshot(...base.diagnostics.toReversed()),
        snapshot(...mirrors, ...head.diagnostics.toReversed(), ...mirrors),
      ),
    ).toEqual(result);
  });

  it('ignores added and removed file pairs and counts a shift with equal totals as zero change', () => {
    const base = snapshot(ab, pair(block('a', 2), block('old', 3)));
    const head = snapshot(
      pair(block('new', 2), block('a', 1)),
      pair(block('b', 21, 30), block('a', 500, 509)),
    );
    expect(compare(base, head).pairs).toMatchObject([
      {
        first: { path: 'a', change: 0 },
        second: { path: 'b', change: 0 },
      },
    ]);
    expect(compare(snapshot(), snapshot())).toMatchObject({
      status: 'complete',
      pairs: [],
      sameFile: [],
    });
  });

  it('unions both endpoints of same-file clones separately from cross-file totals', () => {
    const base = snapshot(ab, pair(block('a', 1, 6), block('./a', 4, 10)));
    const head = snapshot(
      pair(block('a', 7, 13), block('a', 2, 8)),
      ab,
      pair(block('a', 2, 8), block('a', 7, 13)),
    );
    const result = compare(base, head);
    expect(result.sameFile).toEqual([
      {
        path: 'a',
        baseLines: 10,
        headLines: 12,
        change: 2,
        baseExample: { first: block('a', 1, 6), second: block('a', 4, 10) },
        headExample: { first: block('a', 2, 8), second: block('a', 7, 13) },
      },
    ]);
    expect(result.pairs).toMatchObject([
      { first: { path: 'a', headLines: 10, change: 0 }, second: { path: 'b', change: 0 } },
    ]);
  });

  it('keeps distinct path tuples even with separators and sorts by both paths', () => {
    const one = pair(block('a|b', 1), block('c', 2));
    const two = pair(block('a', 1), block('b|c', 2));
    const input = snapshot(one, two, ab);
    expect(
      compare(input, input).pairs.map(({ first, second }) => [first.path, second.path]),
    ).toEqual([
      ['a', 'b'],
      ['a', 'b|c'],
      ['a|b', 'c'],
    ]);
  });

  it('counts inclusive ranges up to the safe integer limit with no per-line expansion', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const head = snapshot(
      pair(block('a', 1, max - 2), block('b', 1)),
      pair(block('a', max), block('b', max)),
    );
    expect(compare(snapshot(ab), head).pairs).toMatchObject([
      {
        first: { headLines: max - 1, change: max - 11 },
        second: { headLines: 2, change: -8 },
      },
    ]);
  });

  it('suppresses comparisons when either inventory is missing or partial', () => {
    const full = snapshot(ab);
    for (const partial of [undefined, { ...full, complete: false }]) {
      for (const result of [compare(full, partial), compare(partial, full)]) {
        expect(result).toMatchObject({
          status: 'incomplete',
          evidenceLevel: null,
          pairs: [],
          sameFile: [],
        });
      }
    }
  });

  it('keeps the weaker evidence level and rejects inconsistent or mismatched tool claims', () => {
    const full = snapshot(ab);
    const model = { ...full, source: 'model' as const, evidenceLevel: 'model_inferred' as const };
    for (const result of [compare(model, full), compare(full, model)]) {
      expect(result).toMatchObject({ source: 'model', evidenceLevel: 'model_inferred' });
    }
    for (const invalid of [
      { ...model, evidenceLevel: full.evidenceLevel },
      { ...full, tool: { ...tool, version: '2.0' } },
      { ...full, tool: { ...tool, name: 'other' } },
    ])
      expect(() => compare(full, invalid)).toThrow('invalid_provenance');
  });

  it('rejects malformed or sparse entries even in unretained groups', () => {
    const full = snapshot(ab);
    for (const bad of [
      block('../escape', 1),
      block('x', 0),
      block('x', 3, 2),
      block('x', 1.5),
      block('x', 1, Number.MAX_SAFE_INTEGER + 1),
    ]) {
      expect(() => compare(full, snapshot(ab, pair(block('z', 1), bad)))).toThrow('invalid_input');
    }
    expect(() =>
      compare({ ...full, diagnostics: new Array<CloneBlockDiagnostic>(1) }, full),
    ).toThrow('invalid_input');
  });

  it('bounds each inventory before grouping or collapsing repeats', () => {
    const full = snapshot(ab);
    const limit = {
      ...full,
      diagnostics: Array<CloneBlockDiagnostic>(CLONE_BLOCK_MAX_PAIRS).fill(ab),
    };
    expect(compare(limit, limit)).toEqual(compare(full, full));
    const excess = { ...full, diagnostics: [...limit.diagnostics, ab] };
    expect(() => compare(full, excess)).toThrow('size_limit');
    expect(() => compare(excess, full)).toThrow('size_limit');
  });
});
