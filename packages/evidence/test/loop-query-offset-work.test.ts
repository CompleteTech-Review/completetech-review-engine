import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_OFFSET_WORK_VERSION,
  compareLoopQueryOffsetWork,
  type LoopQueryOffsetWorkSite,
  type OffsetPaginationStrategy,
} from '../src/loop-query-offset-work.js';

const offset = (
  pageSize: number,
  startOffset: number,
  offsetStep: number,
): OffsetPaginationStrategy => ({
  kind: 'offset',
  pageSize,
  startOffset,
  offsetStep,
});

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  line: number,
  loopBounds: readonly (number | null)[],
  pagination: OffsetPaginationStrategy,
  callsPerIteration: 1 | 'unknown' = 1,
  multiplicity: 'unknown' | 'single' | 'repeated' = 'repeated',
  file = 'src/items.ts',
): LoopQueryOffsetWorkSite => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file,
  line,
  multiplicity,
  loopBounds,
  callsPerIteration,
  pagination,
});

const snapshot = (...sites: LoopQueryOffsetWorkSite[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQueryOffsetWork({ before: before as never, after: after as never });

describe('loop query offset work', () => {
  it('reports offset work growth when requested rows stay stable and skips increase', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, [4], offset(10, 0, 10))),
      snapshot(site('fn-1', 'query-1', 'loadItems', 24, [4], offset(10, 20, 10))),
    );
    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_OFFSET_WORK_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [
        {
          code: 'offset-work-increased',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadItems',
          before: {
            file: 'src/items.ts',
            line: 12,
            iterations: '4',
            pageSize: 10,
            startOffset: 0,
            offsetStep: 10,
            requestedRows: '40',
            cumulativeRequestedSkips: '60',
          },
          after: {
            file: 'src/items.ts',
            line: 24,
            iterations: '4',
            pageSize: 10,
            startOffset: 20,
            offsetStep: 10,
            requestedRows: '40',
            cumulativeRequestedSkips: '140',
          },
          evidenceLevel: 'model_inferred',
          patternBasis: 'inferred_request_pattern',
        },
      ],
    });
  });

  it('handles zero iterations as zero requested rows and zero skips', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, [0, 5], offset(10, 100, 50))),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, [5, 0], offset(10, 500, 200))),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [],
    });
  });

  it('treats constant offsets with unchanged total skips as non-growing', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, [5], offset(20, 40, 0))),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, [5], offset(20, 40, 0))),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('does not report growth for equal total skips with different slopes', () => {
    // 5 iterations:
    // constant: 5 * 20 = 100 skips
    // linear: 0 + 10 + 20 + 30 + 40 = 100 skips
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, [5], offset(10, 20, 0))),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, [5], offset(10, 0, 10))),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('computes very large products exactly via arithmetic series without iterating', () => {
    // N = 1_000_000_000 * 1_000_000_000 = 10^18 (exceeds Number.MAX_SAFE_INTEGER)
    // startOffset = 0, offsetStep = 2
    // S = 2 * N * (N - 1) / 2 = N * (N - 1) = 999999999999999999000000000000000000
    const before = snapshot(
      site('fn-1', 'query-1', 'loadItems', 10, [1_000_000_000, 1_000_000_000], offset(10, 0, 2)),
    );
    const after = snapshot(
      site('fn-1', 'query-1', 'loadItems', 20, [1_000_000_000, 1_000_000_000], offset(10, 1, 2)),
    );
    const result = compare(before, after);
    const n = 1_000_000_000n * 1_000_000_000n;
    const beforeSkips = n * (n - 1n);
    const afterSkips = n + beforeSkips;
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [
        {
          code: 'offset-work-increased',
          before: {
            iterations: n.toString(),
            requestedRows: (n * 10n).toString(),
            cumulativeRequestedSkips: beforeSkips.toString(),
          },
          after: {
            iterations: n.toString(),
            requestedRows: (n * 10n).toString(),
            cumulativeRequestedSkips: afterSkips.toString(),
          },
        },
      ],
    });
  });

  it('distinguishes conversion to cursor pagination as an incomparable strategy', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, [4], offset(10, 0, 10))),
      snapshot(site('fn-1', 'query-1', 'loadItems', 24, [4], { kind: 'cursor' })),
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [
        {
          code: 'incomparable-strategy',
          reason: 'non-offset-strategy',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadItems',
          beforeStrategy: 'offset',
          afterStrategy: 'cursor',
          evidenceLevel: 'model_inferred',
          patternBasis: 'inferred_request_pattern',
        },
      ],
    });
  });

  it('distinguishes missing bounds and unknown calls per iteration from incomparable strategies', () => {
    const result = compare(
      snapshot(
        site('fn-1', 'missing-bound', 'loadItems', 10, [4], offset(10, 0, 10)),
        site('fn-1', 'unknown-calls', 'loadItems', 12, [4], offset(10, 0, 10)),
        site('fn-1', 'changed-rows', 'loadItems', 14, [4], offset(10, 0, 10)),
        site('fn-1', 'growth', 'loadItems', 16, [4], offset(10, 0, 10)),
      ),
      snapshot(
        site('fn-1', 'missing-bound', 'loadItems', 20, [null], offset(10, 0, 10)),
        site('fn-1', 'unknown-calls', 'loadItems', 22, [4], offset(10, 0, 10), 'unknown'),
        site('fn-1', 'changed-rows', 'loadItems', 24, [4], offset(20, 0, 20)),
        site('fn-1', 'growth', 'loadItems', 26, [4], offset(10, 10, 10)),
      ),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'incomparable-strategy',
      'offset-work-increased',
      'missing-bounds',
      'missing-bounds',
    ]);
    const missing = result.diagnostics.filter((d) => d.code === 'missing-bounds');
    expect(missing.map((d) => d.reason)).toEqual([
      'missing-loop-bound',
      'unknown-calls-per-iteration',
    ]);
  });

  it('marks incomplete snapshots inconclusive without partial comparisons', () => {
    const known = snapshot(site('fn-1', 'query-1', 'loadItems', 12, [4], offset(10, 0, 10)));
    expect(compare(known, { complete: false, sites: known.sites })).toEqual({
      validatorVersion: LOOP_QUERY_OFFSET_WORK_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('produces deterministic output regardless of input ordering', () => {
    const a1 = site('fn-b', 's-2', 'second', 10, [3], offset(10, 0, 10));
    const a2 = site('fn-a', 's-1', 'first', 20, [3], offset(10, 0, 10));
    const b1 = site('fn-b', 's-2', 'second', 11, [3], offset(10, 5, 10));
    const b2 = site('fn-a', 's-1', 'first', 21, [3], offset(10, 10, 10));

    const firstOrder = compare(snapshot(a1, a2), snapshot(b1, b2));
    const secondOrder = compare(snapshot(a2, a1), snapshot(b2, b1));
    expect(firstOrder).toEqual(secondOrder);
    expect(
      firstOrder.diagnostics.map((d) =>
        d.code === 'inconclusive' ? d.code : `${d.functionIdentity}:${d.siteIdentity}`,
      ),
    ).toEqual(['fn-a:s-1', 'fn-b:s-2']);
  });

  it('ignores unmatched and non-repeated query sites', () => {
    expect(
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 12, [4], offset(10, 0, 10))),
        snapshot(site('fn-1', 'query-2', 'loadItems', 24, [4], offset(10, 100, 10))),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 12, [4], offset(10, 0, 10))),
        snapshot(site('fn-1', 'query-1', 'loadItems', 24, [4], offset(10, 100, 10), 1, 'single')),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('rejects ambiguous identities and avoids prefix-concatenation collisions', () => {
    expect(() =>
      compare(
        snapshot(
          site('fn-1', 'query-1', 'loadItems', 10, [2], offset(10, 0, 10)),
          site('fn-1', 'query-1', 'loadItems', 12, [2], offset(10, 0, 10)),
        ),
        snapshot(),
      ),
    ).toThrow(/duplicate/);

    expect(() =>
      compare(
        snapshot(
          site('fn-1', 'query-1', 'loadItems', 10, [2], offset(10, 0, 10)),
          site('fn-1', 'query-2', 'otherName', 12, [2], offset(10, 0, 10)),
        ),
        snapshot(),
      ),
    ).toThrow(/contradictory/);

    // ('ab', 'c') and ('a', 'bc') must not collide.
    const distinct = compare(
      snapshot(
        site('ab', 'c', 'fnAB', 10, [2], offset(10, 0, 10)),
        site('a', 'bc', 'fnA', 12, [2], offset(10, 0, 10)),
      ),
      snapshot(
        site('ab', 'c', 'fnAB', 20, [2], offset(10, 10, 10)),
        site('a', 'bc', 'fnA', 22, [2], offset(10, 20, 10)),
      ),
    );
    expect(distinct.status).toBe('complete');
    expect(distinct.diagnostics).toHaveLength(2);
  });

  it('enforces site inventory, loop depth, text, file and numeric validation limits', () => {
    const oversizedSites = Array.from({ length: 10_001 }, (_, index) =>
      site(`fn-${index}`, 'query-1', 'loadItems', 1, [2], offset(10, 0, 10)),
    );
    expect(() => compare({ complete: true, sites: oversizedSites }, snapshot())).toThrow(
      /oversized/,
    );

    const deepLoops = Array.from({ length: 257 }, () => 1);
    expect(() =>
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 1, deepLoops, offset(10, 0, 10))),
        snapshot(),
      ),
    ).toThrow(/invalid/);

    expect(() =>
      compare(snapshot(site('fn-1', 'query-1', 'loadItems', 1, [2], offset(0, 0, 10))), snapshot()),
    ).toThrow(/invalid/);
    expect(() =>
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 1, [2], offset(10, -1, 10))),
        snapshot(),
      ),
    ).toThrow(/invalid/);
    expect(() =>
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 1, [2], offset(10, 0, -1))),
        snapshot(),
      ),
    ).toThrow(/invalid/);
    expect(() =>
      compare(
        snapshot(
          site('fn-1', 'query-1', 'loadItems', 1, [2], { kind: 'cursor', pageSize: 10 } as never),
        ),
        snapshot(),
      ),
    ).toThrow(/invalid|unexpected/);
  });
});
