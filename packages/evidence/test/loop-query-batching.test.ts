import { describe, expect, it } from 'vitest';
import { compareLoopQueryBatching } from '../src/loop-query-batching.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  line: number,
  batchSize: number | null,
  multiplicity: 'unknown' | 'single' | 'repeated' = 'repeated',
) => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file: 'src/items.ts',
  line,
  multiplicity,
  batchSize,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown, itemCount: number | null = 10) =>
  compareLoopQueryBatching({ before: before as never, after: after as never, itemCount });

describe('loop query batching', () => {
  it('reports more calculated calls when a fixed batch size shrinks at a stable site', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, 5)),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, 1)),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'batch-calls-increased',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadItems',
          before: { file: 'src/items.ts', line: 12, batchSize: 5, calls: 2 },
          after: { file: 'src/items.ts', line: 20, batchSize: 1, calls: 10 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not report a lower batch size when exact rounding leaves calls unchanged', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, 6)),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, 5)),
      10,
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('returns zero calls for an empty workload', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, 5)),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, 1)),
      0,
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('binds same-named sites to their function identity', () => {
    const result = compare(
      snapshot(site('fn-a', 'query', 'loadItems', 3, 5)),
      snapshot(site('fn-b', 'query', 'loadItems', 9, 1)),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps unknown counts and unresolved batching inconclusive', () => {
    expect(
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 12, 5)),
        snapshot(site('fn-1', 'query-1', 'loadItems', 20, 1)),
        null,
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    expect(
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 12, null)),
        snapshot(site('fn-1', 'query-1', 'loadItems', 20, 1)),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('rejects unsafe integer counts and batch sizes', () => {
    expect(() =>
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 12, 5)),
        snapshot(site('fn-1', 'query-1', 'loadItems', 20, 1)),
        Number.MAX_SAFE_INTEGER + 1,
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 12, Number.MAX_SAFE_INTEGER + 1)),
        snapshot(site('fn-1', 'query-1', 'loadItems', 20, 1)),
      ),
    ).toThrow();
  });
});
