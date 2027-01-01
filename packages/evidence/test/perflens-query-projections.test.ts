import { describe, expect, it } from 'vitest';
import { comparePerfLensQueryProjections } from '../src/perflens-query-projections.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  file: string,
  line: number,
  projection: { mode: 'unknown' } | { mode: 'all' } | { mode: 'fields'; fields: string[] },
  dataSourceIdentity = 'db:orders',
  multiplicity: 'unknown' | 'single' | 'repeated' = 'repeated',
) => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file,
  line,
  multiplicity,
  dataSourceIdentity,
  projection,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  comparePerfLensQueryProjections({ before: before as never, after: after as never });

describe('PerfLens query projection delta', () => {
  it('reports a repeated query that switches from known fields to all fields', () => {
    const result = compare(
      snapshot(
        site('fn-1', 'query-1', 'loadOrders', 'src/orders.ts', 12, {
          mode: 'fields',
          fields: ['id', 'total'],
        }),
      ),
      snapshot(site('fn-1', 'query-1', 'loadOrders', 'src/orders.ts', 20, { mode: 'all' })),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'projection-became-unbounded',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          before: { file: 'src/orders.ts', line: 12 },
          after: { file: 'src/orders.ts', line: 20 },
          beforeFields: ['id', 'total'],
          afterFields: null,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports wider explicit projections separately and ignores narrower sets', () => {
    const result = compare(
      snapshot(
        site('fn-1', 'wide', 'load', 'src/a.ts', 1, { mode: 'fields', fields: ['id', 'name'] }),
        site('fn-1', 'narrow', 'load', 'src/a.ts', 2, { mode: 'fields', fields: ['id', 'name'] }),
      ),
      snapshot(
        site('fn-1', 'wide', 'load', 'src/a.ts', 4, {
          mode: 'fields',
          fields: ['name', 'id', 'email'],
        }),
        site('fn-1', 'narrow', 'load', 'src/a.ts', 5, { mode: 'fields', fields: ['id'] }),
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'projection-widened',
        functionIdentity: 'fn-1',
        siteIdentity: 'wide',
        functionName: 'load',
        before: { file: 'src/a.ts', line: 1 },
        after: { file: 'src/a.ts', line: 4 },
        beforeFields: ['id', 'name'],
        afterFields: ['email', 'id', 'name'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps an unchanged loop with an unknown projection inconclusive', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'load', 'src/a.ts', 1, { mode: 'fields', fields: ['id'] })),
      snapshot(site('fn-1', 'query-1', 'load', 'src/a.ts', 1, { mode: 'unknown' })),
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('keeps changed data sources inconclusive', () => {
    const result = compare(
      snapshot(
        site(
          'fn-1',
          'query-1',
          'load',
          'src/a.ts',
          1,
          { mode: 'fields', fields: ['id'] },
          'db:old',
        ),
      ),
      snapshot(site('fn-1', 'query-1', 'load', 'src/a.ts', 1, { mode: 'all' }, 'db:new')),
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('matches by function and site identity when unrelated functions share a site name', () => {
    const result = compare(
      snapshot(
        site('fn-a', 'same-name', 'loadA', 'src/a.ts', 1, { mode: 'fields', fields: ['id'] }),
        site('fn-b', 'same-name', 'loadB', 'src/b.ts', 1, { mode: 'fields', fields: ['id'] }),
      ),
      snapshot(
        site('fn-a', 'same-name', 'loadA', 'src/a.ts', 2, {
          mode: 'fields',
          fields: ['id', 'name'],
        }),
        site('fn-b', 'same-name', 'loadB', 'src/b.ts', 2, { mode: 'fields', fields: ['id'] }),
      ),
    );
    expect(
      result.diagnostics.map((item) =>
        item.code === 'inconclusive' ? null : item.functionIdentity,
      ),
    ).toEqual(['fn-a']);
  });

  it('deduplicates repeated fields and does not report reordered inputs or field lists', () => {
    const before = snapshot(
      site('fn-a', 'site-a', 'loadA', 'src/a.ts', 1, {
        mode: 'fields',
        fields: ['id', 'id', 'name'],
      }),
      site('fn-b', 'site-b', 'loadB', 'src/b.ts', 1, { mode: 'fields', fields: ['key', 'value'] }),
    );
    const after = snapshot(
      site('fn-b', 'site-b', 'loadB', 'src/b.ts', 1, { mode: 'fields', fields: ['value', 'key'] }),
      site('fn-a', 'site-a', 'loadA', 'src/a.ts', 1, { mode: 'fields', fields: ['name', 'id'] }),
    );
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('does not compare missing or non-repeated observations and rejects malformed projection data', () => {
    expect(
      compare(
        snapshot(
          site(
            'fn-1',
            'query-1',
            'load',
            'src/a.ts',
            1,
            { mode: 'fields', fields: ['id'] },
            'db:orders',
            'single',
          ),
        ),
        snapshot(
          site('fn-1', 'query-1', 'load', 'src/a.ts', 1, { mode: 'all' }, 'db:orders', 'single'),
        ),
      ).diagnostics,
    ).toEqual([]);
    expect(() =>
      compare(
        snapshot(),
        snapshot(site('fn-1', 'query-1', 'load', 'src/a.ts', 1, { mode: 'fields', fields: [''] })),
      ),
    ).toThrow();
  });

  it('makes incomplete caller observations inconclusive', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'load', 'src/a.ts', 1, { mode: 'fields', fields: ['id'] })),
      { complete: false, sites: [site('fn-1', 'query-1', 'load', 'src/a.ts', 2, { mode: 'all' })] },
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
