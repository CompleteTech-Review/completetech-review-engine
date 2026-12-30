import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_RESULT_GROWTH_VERSION,
  compareLoopQueryResultGrowth,
  type NormalizedRowLimit,
} from '../src/loop-query-result-growth.js';

type Multiplicity = 'unknown' | 'single' | 'repeated';
const finite = (maxRows: number): NormalizedRowLimit => ({ kind: 'finite', maxRows });
const unbounded: NormalizedRowLimit = { kind: 'unbounded' };
const unknown: NormalizedRowLimit = { kind: 'unknown' };
const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  file: string,
  line: number,
  multiplicity: Multiplicity,
  iterations: number | null,
  effectiveLimit: NormalizedRowLimit,
) => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file,
  line,
  multiplicity,
  iterations,
  effectiveLimit,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQueryResultGrowth({ before: before as never, after: after as never });

describe('loop query result growth', () => {
  it('reports increased row budget when iteration growth outweighs a smaller per-read cap', () => {
    const result = compare(
      snapshot(site('fn', 'q', 'load', 'src/a.ts', 4, 'repeated', 10, finite(100))),
      snapshot(site('fn', 'q', 'load', 'src/a.ts', 8, 'repeated', 30, finite(40))),
    );
    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_RESULT_GROWTH_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'row-budget-increased',
          functionIdentity: 'fn',
          siteIdentity: 'q',
          functionName: 'load',
          before: { file: 'src/a.ts', line: 4, iterations: 10, maxRows: 100, upperBound: 1000 },
          after: { file: 'src/a.ts', line: 8, iterations: 30, maxRows: 40, upperBound: 1200 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('ignores offsetting, equal product, and reduced total work changes', () => {
    const before = snapshot(
      site('fn', 'offset', 'load', 'src/a.ts', 1, 'repeated', 10, finite(20)),
      site('fn', 'equal', 'load', 'src/a.ts', 2, 'repeated', 10, finite(20)),
      site('fn', 'reduced', 'load', 'src/a.ts', 3, 'repeated', 10, finite(20)),
    );
    const after = snapshot(
      site('fn', 'offset', 'load', 'src/a.ts', 1, 'repeated', 20, finite(10)),
      site('fn', 'equal', 'load', 'src/a.ts', 2, 'repeated', 20, finite(10)),
      site('fn', 'reduced', 'load', 'src/a.ts', 3, 'repeated', 5, finite(30)),
    );
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('handles zero iterations and reports increased cap when total work still falls', () => {
    const result = compare(
      snapshot(
        site('fn', 'zero', 'load', 'src/a.ts', 1, 'repeated', 0, finite(40)),
        site('fn', 'cap', 'load', 'src/a.ts', 2, 'repeated', 10, finite(10)),
      ),
      snapshot(
        site('fn', 'zero', 'load', 'src/a.ts', 1, 'repeated', 100, finite(1)),
        site('fn', 'cap', 'load', 'src/a.ts', 2, 'repeated', 2, finite(20)),
      ),
    );
    expect(result.diagnostics).toMatchObject([
      {
        code: 'row-budget-increased',
        siteIdentity: 'zero',
        before: { iterations: 0, maxRows: 40, upperBound: 0 },
        after: { iterations: 100, maxRows: 1, upperBound: 100 },
      },
    ]);
    expect(result.diagnostics).toHaveLength(1);
  });

  it('keeps nested site identities and functions distinct', () => {
    const result = compare(
      snapshot(
        site('fn', 'outer/inner', 'loadA', 'src/a.ts', 1, 'repeated', 2, finite(5)),
        site('fn2', 'outer/inner', 'loadB', 'src/b.ts', 1, 'repeated', 2, finite(5)),
      ),
      snapshot(
        site('fn', 'outer/inner', 'loadA', 'src/a.ts', 2, 'repeated', 3, finite(5)),
        site('fn2', 'outer/inner', 'loadB', 'src/b.ts', 2, 'repeated', 2, finite(6)),
      ),
    );
    expect(result.diagnostics).toHaveLength(2);
  });

  it('identifies unknown multiplicity, missing bounds, missing limits, and overflow', () => {
    const before = snapshot(
      site('fn', 'multiplicity', 'load', 'src/a.ts', 1, 'unknown', 2, finite(5)),
      site('fn', 'iterations', 'load', 'src/a.ts', 2, 'repeated', null, finite(5)),
      site('fn', 'limit', 'load', 'src/a.ts', 3, 'repeated', 2, unbounded),
      site('fn', 'overflow', 'load', 'src/a.ts', 4, 'repeated', Number.MAX_SAFE_INTEGER, finite(2)),
    );
    const after = snapshot(
      site('fn', 'multiplicity', 'load', 'src/a.ts', 1, 'repeated', 4, finite(5)),
      site('fn', 'iterations', 'load', 'src/a.ts', 2, 'repeated', 4, finite(5)),
      site('fn', 'limit', 'load', 'src/a.ts', 3, 'repeated', 4, finite(5)),
      site('fn', 'overflow', 'load', 'src/a.ts', 4, 'repeated', 2, finite(5)),
    );
    expect(compare(before, after).diagnostics).toMatchObject([
      { code: 'inconclusive', reason: 'missing-iteration-bound', siteIdentity: 'iterations' },
      { code: 'inconclusive', reason: 'missing-row-limit', siteIdentity: 'limit' },
      { code: 'inconclusive', reason: 'unknown-multiplicity', siteIdentity: 'multiplicity' },
      { code: 'inconclusive', reason: 'overflow', siteIdentity: 'overflow' },
    ]);
  });

  it('returns inconclusive for incomplete input and unknown limits', () => {
    const s = site('fn', 'q', 'load', 'src/a.ts', 1, 'repeated', 2, unknown);
    expect(compare({ complete: false, sites: [s] }, snapshot(s)).diagnostics).toEqual([
      { code: 'inconclusive', reason: 'incomplete-input' },
    ]);
    expect(compare(snapshot(s), snapshot(s)).diagnostics).toMatchObject([
      { code: 'inconclusive', reason: 'missing-row-limit', siteIdentity: 'q' },
    ]);
  });

  it('rejects invalid and duplicate sites and unsafe arithmetic inputs', () => {
    const bad = site('fn', 'q', 'load', 'src/a.ts', 1, 'repeated', -1, finite(5));
    expect(() => compare(snapshot(bad), snapshot(bad))).toThrow();
    expect(() =>
      compare(
        snapshot(site('fn', 'q', 'load', 'src/a.ts', 1, 'repeated', 2, finite(1.5))),
        snapshot(),
      ),
    ).toThrow();
    const duplicate = site('fn', 'q', 'load', 'src/a.ts', 1, 'repeated', 2, finite(5));
    expect(() => compare(snapshot(duplicate), snapshot(duplicate, duplicate))).toThrow();
  });
});
