import { describe, expect, it } from 'vitest';
import { compareLoopQueryBindBudget } from '../src/loop-query-bind-budget.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  line: number,
  batchSize: number | null,
  options: Partial<{
    multiplicity: 'unknown' | 'single' | 'repeated';
    bindStrategy: 'expanded' | 'array' | 'unknown';
    fixedParameters: number | null;
    parametersPerItem: number | null;
    parameterLimit: number | null;
  }> = {},
) => ({
  functionIdentity,
  siteIdentity,
  functionName: `fn${functionIdentity}`,
  file: 'src/items.ts',
  line,
  multiplicity: options.multiplicity ?? 'repeated',
  bindStrategy: options.bindStrategy ?? 'expanded',
  batchSize,
  fixedParameters: options.fixedParameters === undefined ? 2 : options.fixedParameters,
  parametersPerItem: options.parametersPerItem === undefined ? 2 : options.parametersPerItem,
  parameterLimit: options.parameterLimit === undefined ? 10 : options.parameterLimit,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown, itemCount = 10) =>
  compareLoopQueryBindBudget({ before: before as never, after: after as never, itemCount });

describe('loop query bind budget', () => {
  it('reports a newly over-budget retained site with capacity and excess', () => {
    expect(
      compare(
        snapshot(site('a', 'q', 12, 5, { parameterLimit: 12 })),
        snapshot(site('a', 'q', 20, 6)),
      ),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'bind-budget-exceeded',
          functionIdentity: 'a',
          siteIdentity: 'q',
          before: { capacity: 12, peakBoundParameters: 12, excess: 0 },
          after: {
            file: 'src/items.ts',
            line: 20,
            capacity: 10,
            peakBoundParameters: 14,
            excess: 4,
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('counts composite keys and uses the actual item count below batch capacity', () => {
    const result = compare(
      snapshot(site('a', 'q', 1, 5, { parameterLimit: 9 })),
      snapshot(site('a', 'q', 2, 5, { parameterLimit: 7 })),
      3,
    );
    expect(result.diagnostics).toMatchObject([
      { before: { peakBoundParameters: 8 }, after: { peakBoundParameters: 8, excess: 1 } },
    ]);
  });

  it('uses the full batch as the peak when the final batch is partial', () => {
    const result = compare(
      snapshot(
        site('a', 'q', 1, 5, { fixedParameters: 1, parametersPerItem: 2, parameterLimit: 11 }),
      ),
      snapshot(
        site('a', 'q', 2, 5, { fixedParameters: 1, parametersPerItem: 2, parameterLimit: 11 }),
      ),
      7,
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('checks only newly over-budget findings and accepts an exact fit', () => {
    expect(
      compare(
        snapshot(site('a', 'q', 1, 6, { parameterLimit: 10 })),
        snapshot(site('a', 'q', 2, 6, { parameterLimit: 10 })),
        4,
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        snapshot(site('a', 'q', 1, 6, { parameterLimit: 10 })),
        snapshot(site('a', 'q', 2, 6, { parameterLimit: 10 })),
        5,
      ).diagnostics,
    ).toEqual([]);
  });

  it('returns zero bound parameters when there is no work', () => {
    const result = compare(
      snapshot(site('a', 'q', 1, 4, { fixedParameters: 3 })),
      snapshot(site('a', 'q', 2, 1, { fixedParameters: 3 })),
      0,
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('uses an array parameter as a single binding independent of item count', () => {
    const result = compare(
      snapshot(site('a', 'q', 1, 2)),
      snapshot(
        site('a', 'q', 2, 2, {
          bindStrategy: 'array',
          fixedParameters: 9,
          parametersPerItem: 0,
          parameterLimit: 9,
        }),
      ),
      100,
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('makes unknown strategies or missing explicit limits unavailable', () => {
    expect(
      compare(
        snapshot(site('a', 'q', 1, 5)),
        snapshot(site('a', 'q', 2, 5, { bindStrategy: 'unknown' })),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    expect(
      compare(
        snapshot(site('a', 'q', 1, 5)),
        snapshot(site('a', 'q', 2, 5, { parameterLimit: null })),
      ),
    ).toMatchObject({ status: 'inconclusive' });
  });

  it('sorts diagnostics by stable identity regardless of input order', () => {
    const first = compare(
      snapshot(site('z', 'q', 1, 2), site('a', 'q', 3, 2)),
      snapshot(site('z', 'q', 2, 6), site('a', 'q', 4, 6)),
    );
    const second = compare(
      snapshot(site('a', 'q', 3, 2), site('z', 'q', 1, 2)),
      snapshot(site('a', 'q', 4, 6), site('z', 'q', 2, 6)),
    );
    expect(first).toEqual(second);
    expect(
      first.diagnostics.map((diagnostic) =>
        diagnostic.code === 'inconclusive' ? '' : diagnostic.functionIdentity,
      ),
    ).toEqual(['a', 'z']);
  });

  it('rejects malformed, duplicate and unsafe values', () => {
    expect(() => compare(null, snapshot())).toThrow();
    expect(() => compare(snapshot(site('a', 'q', 0, 2)), snapshot())).toThrow();
    expect(() =>
      compare(snapshot(site('a', 'q', 1, 2, { parametersPerItem: -1 })), snapshot()),
    ).toThrow();
    expect(() =>
      compare(snapshot(site('a', 'q', 1, 2)), snapshot(), Number.MAX_SAFE_INTEGER + 1),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(
          site('a', 'q', 1, Number.MAX_SAFE_INTEGER, {
            parametersPerItem: Number.MAX_SAFE_INTEGER,
          }),
        ),
        snapshot(),
      ),
    ).not.toThrow();
  });
});
