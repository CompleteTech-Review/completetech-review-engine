import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_PAGINATION_GAPS_VERSION,
  compareLoopQueryPaginationGaps,
  type LoopQueryPaginationGapDiagnostic,
} from '../src/loop-query-pagination-gaps.js';
import type {
  LoopQueryOffsetWorkSite,
  LoopQueryOffsetWorkSnapshot,
  OffsetPaginationStrategy,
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

const snapshot = (...sites: LoopQueryOffsetWorkSite[]): LoopQueryOffsetWorkSnapshot => ({
  complete: true,
  sites,
});

const compare = (before: unknown, after: unknown) =>
  compareLoopQueryPaginationGaps({ before: before as never, after: after as never });

/** Explicit window enumeration oracle for small inputs. */
function enumerateGaps(
  iterations: number,
  pageSize: number,
  startOffset: number,
  offsetStep: number,
): {
  firstSkippedInterval: { start: string; end: string; length: string } | null;
  totalSkippedPositions: string;
  gapCount: string;
} {
  if (iterations <= 1) {
    return { firstSkippedInterval: null, totalSkippedPositions: '0', gapCount: '0' };
  }
  const windows: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < iterations; i += 1) {
    const start = startOffset + i * offsetStep;
    windows.push({ start, end: start + pageSize });
  }
  // Track gaps strictly between consecutive requested windows inside the traversed span.
  let firstSkippedInterval: { start: string; end: string; length: string } | null = null;
  let totalSkipped = 0;
  let gapCount = 0;
  for (let i = 0; i < windows.length - 1; i += 1) {
    const current = windows[i]!;
    const next = windows[i + 1]!;
    if (next.start > current.end) {
      const length = next.start - current.end;
      if (firstSkippedInterval === null) {
        firstSkippedInterval = {
          start: String(current.end),
          end: String(next.start),
          length: String(length),
        };
      }
      totalSkipped += length;
      gapCount += 1;
    }
  }
  return {
    firstSkippedInterval,
    totalSkippedPositions: String(totalSkipped),
    gapCount: String(gapCount),
  };
}

interface FixtureCase {
  id: string;
  label: 'gap-introduced' | 'no-gap' | 'inconclusive';
  before: LoopQueryOffsetWorkSnapshot;
  after: LoopQueryOffsetWorkSnapshot;
  expected: {
    status: 'complete' | 'inconclusive';
    gapIntroduced: boolean;
    firstSkippedInterval: { start: string; end: string; length: string } | null;
    totalSkippedPositions: string | null;
  };
}

interface FixtureDocument {
  version: number;
  profile: string;
  provenance: string;
  cases: FixtureCase[];
}

describe('loop query pagination gaps', () => {
  it('reports newly introduced gaps with first skipped interval and total skipped positions', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, [4], offset(10, 0, 10))),
      snapshot(site('fn-1', 'query-1', 'loadItems', 24, [4], offset(10, 5, 16))),
    );
    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_PAGINATION_GAPS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [
        {
          code: 'pagination-gap-introduced',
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
            gapCount: '0',
            totalSkippedPositions: '0',
            firstSkippedInterval: null,
          },
          after: {
            file: 'src/items.ts',
            line: 24,
            iterations: '4',
            pageSize: 10,
            startOffset: 5,
            offsetStep: 16,
            gapCount: '3',
            totalSkippedPositions: '18',
            firstSkippedInterval: {
              start: '15',
              end: '21',
              length: '6',
            },
          },
          evidenceLevel: 'model_inferred',
          patternBasis: 'inferred_request_pattern',
        },
      ],
    });
  });

  it('excludes positions before the initial request and after the final window', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 10, [3], offset(10, 0, 10))),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, [3], offset(10, 500, 10))),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [],
    });

    const single = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 10, [1], offset(10, 0, 10))),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, [1], offset(10, 500, 999))),
    );
    expect(single).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('scores all hand-labeled evaluation fixture schedules accurately', () => {
    const fixturePath = resolve(
      process.cwd(),
      '../../fixtures/evaluation/loop-query-pagination-gaps-v1.json',
    );
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as FixtureDocument;
    expect(fixture.version).toBe(1);
    expect(fixture.profile).toBe('loop-query-pagination-gaps-v1');

    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;

    for (const testCase of fixture.cases) {
      const result = compareLoopQueryPaginationGaps({
        before: testCase.before,
        after: testCase.after,
      });

      expect(result.validatorVersion, testCase.id).toBe(LOOP_QUERY_PAGINATION_GAPS_VERSION);
      expect(result.evidenceLevel, testCase.id).toBe('model_inferred');
      expect(result.patternBasis, testCase.id).toBe('inferred_request_pattern');
      expect(result.status, testCase.id).toBe(testCase.expected.status);

      const gapDiagnostics = result.diagnostics.filter(
        (
          d,
        ): d is Extract<LoopQueryPaginationGapDiagnostic, { code: 'pagination-gap-introduced' }> =>
          d.code === 'pagination-gap-introduced',
      );
      const predictedGap = gapDiagnostics.length > 0;
      expect(predictedGap, testCase.id).toBe(testCase.expected.gapIntroduced);

      if (testCase.expected.gapIntroduced) {
        expect(gapDiagnostics, testCase.id).toHaveLength(1);
        const gap = gapDiagnostics[0]!;
        expect(gap.after.firstSkippedInterval, testCase.id).toEqual(
          testCase.expected.firstSkippedInterval,
        );
        expect(gap.after.totalSkippedPositions, testCase.id).toBe(
          testCase.expected.totalSkippedPositions,
        );
      }

      if (predictedGap && testCase.label === 'gap-introduced') truePositives += 1;
      if (predictedGap && testCase.label !== 'gap-introduced') falsePositives += 1;
      if (!predictedGap && testCase.label === 'gap-introduced') falseNegatives += 1;
    }

    expect(truePositives).toBeGreaterThan(0);
    expect(falsePositives).toBe(0);
    expect(falseNegatives).toBe(0);
  });

  it('matches explicit window enumeration for small schedules', () => {
    for (const iterations of [0, 1, 2, 3, 5]) {
      for (const pageSize of [1, 3, 4]) {
        for (const startOffset of [0, 2, 7]) {
          for (const offsetStep of [0, 1, 3, 4, 6]) {
            const oracle = enumerateGaps(iterations, pageSize, startOffset, offsetStep);
            const result = compare(
              snapshot(site('fn-1', 'q-1', 'scan', 1, [iterations], offset(pageSize, 0, pageSize))),
              snapshot(
                site(
                  'fn-1',
                  'q-1',
                  'scan',
                  2,
                  [iterations],
                  offset(pageSize, startOffset, offsetStep),
                ),
              ),
            );
            expect(result.status).toBe('complete');
            const expectedGap = oracle.firstSkippedInterval !== null;
            if (expectedGap) {
              expect(result.diagnostics).toHaveLength(1);
              const diag = result.diagnostics[0]!;
              expect(diag.code).toBe('pagination-gap-introduced');
              if (diag.code === 'pagination-gap-introduced') {
                expect(diag.after.firstSkippedInterval).toEqual(oracle.firstSkippedInterval);
                expect(diag.after.totalSkippedPositions).toBe(oracle.totalSkippedPositions);
                expect(diag.after.gapCount).toBe(oracle.gapCount);
              }
            } else {
              expect(result.diagnostics).toEqual([]);
            }
          }
        }
      }
    }
  });

  it('keeps cursor, unknown, missing bounds, unknown calls and incomplete snapshots inconclusive', () => {
    const result = compare(
      snapshot(
        site('fn-1', 'cursor', 'loadItems', 10, [4], offset(10, 0, 10)),
        site('fn-1', 'unknown-strat', 'loadItems', 12, [4], offset(10, 0, 10)),
        site('fn-1', 'missing-bound', 'loadItems', 14, [4], offset(10, 0, 10)),
        site('fn-1', 'unknown-calls', 'loadItems', 16, [4], offset(10, 0, 10)),
        site('fn-1', 'gap', 'loadItems', 18, [4], offset(10, 0, 10)),
      ),
      snapshot(
        site('fn-1', 'cursor', 'loadItems', 20, [4], { kind: 'cursor' }),
        site('fn-1', 'unknown-strat', 'loadItems', 22, [4], { kind: 'unknown' }),
        site('fn-1', 'missing-bound', 'loadItems', 24, [null], offset(10, 0, 20)),
        site('fn-1', 'unknown-calls', 'loadItems', 26, [4], offset(10, 0, 20), 'unknown'),
        site('fn-1', 'gap', 'loadItems', 28, [4], offset(10, 0, 20)),
      ),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'incomparable-strategy',
      'pagination-gap-introduced',
      'missing-bounds',
      'missing-bounds',
      'incomparable-strategy',
    ]);

    const incomplete = compare(
      snapshot(site('fn-1', 'q-1', 'loadItems', 10, [4], offset(10, 0, 10))),
      { complete: false, sites: [] },
    );
    expect(incomplete).toEqual({
      validatorVersion: LOOP_QUERY_PAGINATION_GAPS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('produces deterministic output regardless of input ordering', () => {
    const a1 = site('fn-b', 's-2', 'second', 10, [3], offset(10, 0, 10));
    const a2 = site('fn-a', 's-1', 'first', 20, [3], offset(10, 0, 10));
    const b1 = site('fn-b', 's-2', 'second', 11, [3], offset(10, 0, 15));
    const b2 = site('fn-a', 's-1', 'first', 21, [3], offset(10, 0, 20));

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
        snapshot(site('fn-1', 'query-2', 'loadItems', 24, [4], offset(10, 0, 100))),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 12, [4], offset(10, 0, 10))),
        snapshot(site('fn-1', 'query-1', 'loadItems', 24, [4], offset(10, 0, 100), 1, 'single')),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('rejects invalid inputs, duplicate sites, contradictory names and unsafe integers', () => {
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
        site('ab', 'c', 'fnAB', 20, [2], offset(10, 0, 20)),
        site('a', 'bc', 'fnA', 22, [2], offset(10, 0, 30)),
      ),
    );
    expect(distinct.status).toBe('complete');
    expect(distinct.diagnostics).toHaveLength(2);

    expect(() =>
      compare(
        snapshot(
          site('fn-1', 'query-1', 'loadItems', 1, [2], offset(10, Number.MAX_SAFE_INTEGER + 1, 10)),
        ),
        snapshot(),
      ),
    ).toThrow(/invalid/);

    expect(() =>
      compare(snapshot(site('fn-1', 'query-1', 'loadItems', 1, [2], offset(0, 0, 10))), snapshot()),
    ).toThrow(/invalid/);
  });
});
