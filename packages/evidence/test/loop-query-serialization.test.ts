import { describe, expect, it } from 'vitest';
import { compareLoopQuerySerialization } from '../src/loop-query-serialization.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  line: number,
  concurrencyLimit: number | null,
  multiplicity: 'unknown' | 'single' | 'repeated' = 'repeated',
  file = 'src/items.ts',
) => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file,
  line,
  multiplicity,
  concurrencyLimit,
});
const snapshot = (sites: ReturnType<typeof site>[], complete = true) => ({ complete, sites });
const compare = (before: unknown, after: unknown, workItemCount: number | null = 10) =>
  compareLoopQuerySerialization({
    before: before as never,
    after: after as never,
    workItemCount,
  });

describe('loop query serialization', () => {
  it('reports increased minimum dispatch waves when bounded concurrency becomes serial', () => {
    const result = compare(
      snapshot([site('fn-1', 'query-1', 'loadItems', 12, 4, 'repeated', 'src/before.ts')]),
      snapshot([site('fn-1', 'query-1', 'loadItems', 28, 1, 'repeated', 'src/after.ts')]),
      10,
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'dispatch-waves-increased',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadItems',
          before: { file: 'src/before.ts', line: 12, concurrencyLimit: 4, dispatchWaves: 3 },
          after: { file: 'src/after.ts', line: 28, concurrencyLimit: 1, dispatchWaves: 10 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('handles nondivisible counts and skips reductions that keep waves unchanged', () => {
    const unchanged = compare(
      snapshot([site('fn-1', 'query-1', 'loadItems', 12, 6)]),
      snapshot([site('fn-1', 'query-1', 'loadItems', 20, 5)]),
      10,
    );
    expect(unchanged.status).toBe('complete');
    expect(unchanged.diagnostics).toEqual([]);

    const increased = compare(
      snapshot([site('fn-1', 'query-1', 'loadItems', 12, 3)]),
      snapshot([site('fn-1', 'query-1', 'loadItems', 20, 2)]),
      7,
    );
    expect(increased.diagnostics).toMatchObject([
      {
        code: 'dispatch-waves-increased',
        before: { concurrencyLimit: 3, dispatchWaves: 3 },
        after: { concurrencyLimit: 2, dispatchWaves: 4 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles concurrency limits larger than the work item set', () => {
    const stillOneWave = compare(
      snapshot([site('fn-1', 'query-1', 'loadItems', 12, 10)]),
      snapshot([site('fn-1', 'query-1', 'loadItems', 20, 4)]),
      3,
    );
    expect(stillOneWave.status).toBe('complete');
    expect(stillOneWave.diagnostics).toEqual([]);

    const serialized = compare(
      snapshot([site('fn-1', 'query-1', 'loadItems', 12, 10)]),
      snapshot([site('fn-1', 'query-1', 'loadItems', 20, 1)]),
      3,
    );
    expect(serialized.diagnostics).toMatchObject([
      {
        code: 'dispatch-waves-increased',
        before: { concurrencyLimit: 10, dispatchWaves: 1 },
        after: { concurrencyLimit: 1, dispatchWaves: 3 },
      },
    ]);
  });

  it('ignores single and unknown multiplicity access sites', () => {
    const result = compare(
      snapshot([
        site('fn-1', 'single-site', 'loadOne', 5, 4, 'single'),
        site('fn-2', 'unknown-site', 'loadMaybe', 9, 4, 'unknown'),
      ]),
      snapshot([
        site('fn-1', 'single-site', 'loadOne', 6, 1, 'single'),
        site('fn-2', 'unknown-site', 'loadMaybe', 10, 1, 'unknown'),
      ]),
      10,
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('binds same-named sites to their function identity', () => {
    const result = compare(
      snapshot([site('fn-a', 'query', 'loadItems', 3, 4)]),
      snapshot([site('fn-b', 'query', 'loadItems', 9, 1)]),
      10,
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive for missing limits, missing work count, or incomplete snapshots', () => {
    expect(
      compare(
        snapshot([site('fn-1', 'query-1', 'loadItems', 12, null)]),
        snapshot([site('fn-1', 'query-1', 'loadItems', 20, 1)]),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    expect(
      compare(
        snapshot([site('fn-1', 'query-1', 'loadItems', 12, 4)]),
        snapshot([site('fn-1', 'query-1', 'loadItems', 20, null)]),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    expect(
      compare(
        snapshot([site('fn-1', 'query-1', 'loadItems', 12, 4)]),
        snapshot([site('fn-1', 'query-1', 'loadItems', 20, 1)]),
        null,
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    expect(
      compare(
        snapshot([site('fn-1', 'query-1', 'loadItems', 12, 4)], false),
        snapshot([site('fn-1', 'query-1', 'loadItems', 20, 1)]),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    expect(
      compare(
        snapshot([site('fn-1', 'query-1', 'loadItems', 12, 4)]),
        snapshot([site('fn-1', 'query-1', 'loadItems', 20, 1)], false),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('rejects duplicate site identities and contradictory function names', () => {
    expect(() =>
      compare(
        snapshot([
          site('fn-1', 'query-1', 'loadItems', 12, 4),
          site('fn-1', 'query-1', 'loadItems', 14, 2),
        ]),
        snapshot([site('fn-1', 'query-1', 'loadItems', 20, 1)]),
      ),
    ).toThrow(/duplicate/);

    expect(() =>
      compare(
        snapshot([
          site('fn-1', 'query-1', 'loadItems', 12, 4),
          site('fn-1', 'query-2', 'otherName', 14, 4),
        ]),
        snapshot([site('fn-1', 'query-1', 'loadItems', 20, 1)]),
      ),
    ).toThrow(/contradictory/);
  });

  it('computes exact wave counts at safe integer boundaries and rejects unsafe or non-positive values', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const boundary = compare(
      snapshot([site('fn-1', 'query-1', 'loadItems', 12, maxSafe - 1)]),
      snapshot([site('fn-1', 'query-1', 'loadItems', 20, 1)]),
      maxSafe,
    );
    expect(boundary.diagnostics).toMatchObject([
      {
        code: 'dispatch-waves-increased',
        before: { concurrencyLimit: maxSafe - 1, dispatchWaves: 2 },
        after: { concurrencyLimit: 1, dispatchWaves: maxSafe },
      },
    ]);

    expect(() =>
      compare(
        snapshot([site('fn-1', 'query-1', 'loadItems', 12, 4)]),
        snapshot([site('fn-1', 'query-1', 'loadItems', 20, 1)]),
        0,
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot([site('fn-1', 'query-1', 'loadItems', 12, 4)]),
        snapshot([site('fn-1', 'query-1', 'loadItems', 20, 1)]),
        maxSafe + 1,
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot([site('fn-1', 'query-1', 'loadItems', 12, maxSafe + 1)]),
        snapshot([site('fn-1', 'query-1', 'loadItems', 20, 1)]),
        10,
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot([site('fn-1', 'query-1', 'loadItems', 12, 0)]),
        snapshot([site('fn-1', 'query-1', 'loadItems', 20, 1)]),
        10,
      ),
    ).toThrow();
  });
});
