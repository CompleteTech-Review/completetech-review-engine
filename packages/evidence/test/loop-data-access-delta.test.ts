import { describe, expect, it } from 'vitest';
import { compareLoopDataAccess } from '../src/loop-data-access-delta.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  name: string,
  file: string,
  line: number,
  multiplicity: 'unknown' | 'single' | 'repeated',
) => ({ functionIdentity, siteIdentity, functionName: name, file, line, multiplicity });
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopDataAccess({ before: before as never, after: after as never });

describe('loop data access delta', () => {
  it('detects an access moved into a repeated region using stable identities', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 12, 'single')),
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 20, 'repeated')),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'access-became-repeated',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadItems',
          before: { file: 'src/items.ts', line: 12, multiplicity: 'single' },
          after: { file: 'src/items.ts', line: 20, multiplicity: 'repeated' },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('detects a newly introduced repeated access and a removed repeated region', () => {
    const result = compare(
      snapshot(site('fn-1', 'old', 'loadItems', 'src/items.ts', 12, 'repeated')),
      snapshot(
        site('fn-1', 'old', 'loadItems', 'src/items.ts', 12, 'single'),
        site('fn-2', 'new', 'loadOther', 'src/other.ts', 8, 'repeated'),
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'repetition-removed',
        functionIdentity: 'fn-1',
        siteIdentity: 'old',
        functionName: 'loadItems',
        before: { file: 'src/items.ts', line: 12, multiplicity: 'repeated' },
        after: { file: 'src/items.ts', line: 12, multiplicity: 'single' },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'new-repeated-access',
        functionIdentity: 'fn-2',
        siteIdentity: 'new',
        functionName: 'loadOther',
        before: null,
        after: { file: 'src/other.ts', line: 8, multiplicity: 'repeated' },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps same-named functions distinct by stable identity', () => {
    const result = compare(
      snapshot(site('fn-a', 'site-a', 'load', 'src/a.ts', 3, 'single')),
      snapshot(
        site('fn-a', 'site-a', 'load', 'src/a.ts', 3, 'single'),
        site('fn-b', 'site-b', 'load', 'src/b.ts', 9, 'repeated'),
      ),
    );
    expect(
      result.diagnostics.map((item) =>
        item.code === 'inconclusive' ? null : item.functionIdentity,
      ),
    ).toEqual(['fn-b']);
  });

  it('does not infer repetition from unknown multiplicity', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 12, 'unknown')),
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 20, 'repeated')),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('makes incomplete snapshots inconclusive without speculative deltas', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 12, 'single')),
      {
        complete: false,
        sites: [site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 20, 'repeated')],
      },
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('rejects duplicate or contradictory records and oversized inventories', () => {
    const duplicate = site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 12, 'single');
    expect(() =>
      compare(snapshot(duplicate), snapshot(duplicate, { ...duplicate, multiplicity: 'repeated' })),
    ).toThrow();
    expect(() =>
      compare(snapshot(), {
        complete: true,
        sites: Array.from({ length: 10001 }, (_, i) =>
          site(`fn-${i}`, 'q', 'load', 'src/a.ts', 1, 'single'),
        ),
      }),
    ).toThrow();
    expect(() =>
      compare(snapshot(), snapshot(site('fn-1', 'q', 'load', '../secret.ts', 1, 'single'))),
    ).toThrow();
  });
});
