import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_OVERFETCH_WINDOW_VERSION,
  compareLoopQueryOverfetchWindow,
  type LoopQueryOverfetchWindowSite,
  type ReturnedRowBound,
} from '../src/loop-query-overfetch-window.js';

const site = (
  overrides: Partial<LoopQueryOverfetchWindowSite> = {},
): LoopQueryOverfetchWindowSite => ({
  functionIdentity: 'fn-1',
  operationIdentity: 'query-1',
  functionName: 'loadPage',
  file: 'src/items.ts',
  line: 12,
  returnedRows: { kind: 'exact', rows: 10 },
  sliceStart: 2,
  sliceCount: 5,
  repetitions: 3,
  ...overrides,
});
const snap = (...sites: LoopQueryOverfetchWindowSite[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQueryOverfetchWindow({ before: before as never, after: after as never });
describe('loop query overfetch window', () => {
  it('reports separately discarded prefix and suffix and stable locations', () => {
    const before = site();
    const after = site({
      file: 'src/new-items.ts',
      line: 41,
      sliceStart: 1,
      sliceCount: 7,
      repetitions: 4,
    });
    expect(compare(snap(before), snap(after))).toMatchObject({
      validatorVersion: LOOP_QUERY_OVERFETCH_WINDOW_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'overfetch-window-changed',
          functionIdentity: 'fn-1',
          operationIdentity: 'query-1',
          before: {
            file: 'src/items.ts',
            line: 12,
            prefixPerCall: 2,
            suffixPerCall: 3,
            prefixTotal: 6,
            suffixTotal: 9,
            totalKind: 'exact',
          },
          after: {
            file: 'src/new-items.ts',
            line: 41,
            prefixPerCall: 1,
            suffixPerCall: 2,
            prefixTotal: 4,
            suffixTotal: 8,
            totalKind: 'exact',
          },
        },
      ],
    });
  });

  it('handles empty slices, partial final windows, clipping and exact consumption', () => {
    const run = (rows: number, start: number, count: number) => {
      const result = compare(
        snap(site({ line: 11 })),
        snap(site({ returnedRows: { kind: 'exact', rows }, sliceStart: start, sliceCount: count })),
      );
      return result.diagnostics[0];
    };
    expect(run(10, 2, 0)).toMatchObject({ after: { prefixPerCall: 2, suffixPerCall: 8 } });
    expect(run(10, 2, 5)).toMatchObject({ after: { prefixPerCall: 2, suffixPerCall: 3 } });
    expect(run(10, 20, 5)).toMatchObject({ after: { prefixPerCall: 10, suffixPerCall: 0 } });
    expect(run(10, 2, 8)).toMatchObject({ after: { prefixPerCall: 2, suffixPerCall: 0 } });
    expect(run(10, 0, 10)).toMatchObject({ after: { prefixPerCall: 0, suffixPerCall: 0 } });
  });

  it('marks known upper bounds separately and unknown returned counts as unknown totals', () => {
    const upper: ReturnedRowBound = { kind: 'upper-bound', rows: 10 };
    expect(compare(snap(site()), snap(site({ returnedRows: upper }))).diagnostics[0]).toMatchObject(
      {
        after: {
          prefixPerCall: 2,
          suffixPerCall: 3,
          prefixTotal: 6,
          suffixTotal: 9,
          totalKind: 'upper-bound',
        },
      },
    );
    expect(
      compare(snap(site()), snap(site({ returnedRows: { kind: 'unknown' } }))).diagnostics[0],
    ).toMatchObject({
      after: {
        prefixPerCall: null,
        suffixPerCall: null,
        prefixTotal: null,
        suffixTotal: null,
        totalKind: 'unknown',
      },
    });
  });

  it('reports changed repetition counts and avoids unsafe products', () => {
    expect(compare(snap(site()), snap(site({ repetitions: 4 }))).diagnostics[0]).toMatchObject({
      before: { repetitions: 3, prefixTotal: 6, suffixTotal: 9 },
      after: { repetitions: 4, prefixTotal: 8, suffixTotal: 12 },
    });
    expect(
      compare(
        snap(site()),
        snap(
          site({
            returnedRows: { kind: 'exact', rows: Number.MAX_SAFE_INTEGER },
            sliceStart: Number.MAX_SAFE_INTEGER,
            repetitions: Number.MAX_SAFE_INTEGER,
          }),
        ),
      ).diagnostics[0],
    ).toMatchObject({
      after: { prefixTotal: null, suffixTotal: null, totalKind: 'unknown' },
    });
  });

  it('compares stable operation identities across moved locations and separates functions', () => {
    const prev = site();
    const next = site({ line: 20, sliceCount: 6 });
    const second = site({
      functionIdentity: 'fn-2',
      operationIdentity: 'query-1',
      functionName: 'loadOther',
      file: 'src/other.ts',
    });
    const result = compare(snap(prev, second), snap(next, second));
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      functionIdentity: 'fn-1',
      before: { line: 12 },
      after: { line: 20 },
    });
  });

  it('returns inconclusive for incomplete inventories and validates bounded input', () => {
    expect(compare({ complete: false, sites: [] }, snap())).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    const invalid = (returnedRows: unknown) => ({ ...site(), returnedRows });
    expect(() => compare(snap(), snap(invalid({ kind: 'exact', rows: -1 }) as never))).toThrow();
    expect(() => compare(snap(), snap(site({ sliceStart: -1 })))).toThrow();
    expect(() =>
      compare(snap(), snap(site({ repetitions: Number.MAX_SAFE_INTEGER + 1 }))),
    ).toThrow();
    expect(() => compare(snap(), snap(site({ file: '../private.ts' })))).toThrow();
    expect(() => compare(snap(site()), snap(site(), site()))).toThrow();
  });
});
