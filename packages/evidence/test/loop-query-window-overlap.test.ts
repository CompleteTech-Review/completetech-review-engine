import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryWindowOverlap,
  type LoopQueryWindowGroup,
  type LoopQueryWindowOverlapSite,
} from '../src/loop-query-window-overlap.js';

const page = (offset: number, limit: number) => ({ offset, limit });
const group = (
  windows: LoopQueryWindowGroup['windows'],
  overrides: Partial<LoopQueryWindowGroup> = {},
): LoopQueryWindowGroup => ({
  partitionIdentity: 'east',
  orderedResultIdentity: 'items-by-id',
  cardinality: 100,
  windows,
  ...overrides,
});
const site = (...groups: LoopQueryWindowGroup[]): LoopQueryWindowOverlapSite => ({
  functionIdentity: 'load',
  functionName: 'loadItems',
  siteIdentity: 'query',
  file: 'src/items.ts',
  line: 8,
  groups,
});
const snapshot = (...sites: LoopQueryWindowOverlapSite[]) => ({ complete: true, sites });
const compare = (before: LoopQueryWindowOverlapSite, after: LoopQueryWindowOverlapSite) =>
  compareLoopQueryWindowOverlap({ before: snapshot(before), after: snapshot(after) });
const adjacent = site(group([page(0, 10), page(10, 10)]));
const overlapping = site(group([page(5, 10), page(0, 10)]));

describe('loop query window overlap', () => {
  it('reports growth at a moved site with unchanged request count and limits', () => {
    const after = { ...overlapping, file: 'src/load.ts', line: 25, sql: 'unused' };
    expect(compare(adjacent, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'window-overlap-increased',
          functionIdentity: 'load',
          functionName: 'loadItems',
          siteIdentity: 'query',
          before: {
            file: 'src/items.ts',
            line: 8,
            requests: 2,
            requestedPositions: 20,
            distinctPositions: 20,
            repeatedPositions: 0,
          },
          after: {
            file: 'src/load.ts',
            line: 25,
            requests: 2,
            requestedPositions: 20,
            distinctPositions: 15,
            repeatedPositions: 5,
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('counts every additional request for nested and duplicate positions, preserving gaps', () => {
    const windows = Object.freeze([
      page(12, 4),
      page(3, 2),
      page(0, 10),
      page(7, 6),
      page(3, 2),
      page(20, 1),
    ]);
    expect(compare(adjacent, site(group(windows))).diagnostics).toMatchObject([
      {
        after: { requests: 6, requestedPositions: 25, distinctPositions: 17, repeatedPositions: 8 },
      },
    ]);
  });

  it('clips both totals at the last position and ignores repeated empty windows', () => {
    const clipped = (...windows: ReturnType<typeof page>[]) =>
      site(group(windows, { cardinality: 7 }));
    const empty = clipped(page(7, 9), page(8, 9), page(8, 9), page(2, 0));
    expect(compare(clipped(), empty).diagnostics).toEqual([]);
    expect(compare(empty, clipped(page(3, 8), page(5, 5), page(9, 2))).diagnostics).toMatchObject([
      {
        before: { requests: 4, requestedPositions: 0, distinctPositions: 0 },
        after: { requests: 3, requestedPositions: 6, distinctPositions: 4, repeatedPositions: 2 },
      },
    ]);
    const none = site(group([], { cardinality: 0 }));
    expect(
      compare(none, site(group([page(0, 4), page(0, 4)], { cardinality: 0 }))).diagnostics,
    ).toEqual([]);
  });

  it('keeps partitions and ordered results independent even at identical offsets', () => {
    const east = group([page(0, 10)]);
    const west = { ...east, partitionIdentity: 'west' };
    const other = { ...east, orderedResultIdentity: 'items-by-name' };
    const before = site(east, west, other);
    const after = site(other, { ...west, windows: [page(0, 10), page(8, 10)] }, east);
    expect(compare(before, after).diagnostics).toMatchObject([
      {
        before: { requestedPositions: 30, distinctPositions: 30, repeatedPositions: 0 },
        after: { requestedPositions: 40, distinctPositions: 38, repeatedPositions: 2 },
      },
    ]);
  });

  it('compares net repeats at the site when overlap moves between partitions', () => {
    const split = (eastOffset: number, westOffset: number) =>
      site(
        group([page(0, 10), page(eastOffset, 10)]),
        group([page(0, 10), page(westOffset, 10)], { partitionIdentity: 'west' }),
      );
    expect(compare(split(0, 10), split(6, 4)).diagnostics).toEqual([]);
    expect(compare(split(0, 10), split(6, 3)).diagnostics).toMatchObject([
      { before: { repeatedPositions: 10 }, after: { repeatedPositions: 11 } },
    ]);
  });

  it('keeps comparable findings when a different site changes its group set', () => {
    const second = { ...adjacent, siteIdentity: 'second' };
    expect(
      compareLoopQueryWindowOverlap({
        before: snapshot(second, adjacent),
        after: snapshot(overlapping, { ...second, groups: [] }),
      }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        { code: 'window-overlap-increased', siteIdentity: 'query' },
        { code: 'inconclusive', siteIdentity: 'second' },
      ],
    });
  });

  it.each([
    { orderedResultIdentity: 'items-by-name' },
    { orderedResultIdentity: null },
    { partitionIdentity: 'west' },
    { cardinality: 90 },
    { cardinality: null },
  ])('cannot compare a changed or unconfirmed group %o', (change) => {
    const after = site(group([page(0, 10), page(0, 10)], change));
    expect(compare(adjacent, after)).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', siteIdentity: 'query' }],
    });
  });

  it('suppresses all findings for either incomplete inventory', () => {
    for (const complete of [true, false]) {
      expect(
        compareLoopQueryWindowOverlap({
          before: { complete, sites: [adjacent] },
          after: { complete: !complete, sites: [overlapping] },
        }),
      ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    }
  });

  it('ignores equal or lower overlap, new sites and removed sites', () => {
    expect(compare(overlapping, adjacent).diagnostics).toEqual([]);
    expect(compare(overlapping, site(group([page(0, 10), page(5, 10)]))).diagnostics).toEqual([]);
    expect(compare(adjacent, { ...overlapping, siteIdentity: 'other' }).diagnostics).toEqual([]);
    expect(compare(adjacent, { ...overlapping, functionIdentity: 'other' }).diagnostics).toEqual(
      [],
    );
  });

  it('orders retained sites deterministically without concatenation collisions', () => {
    const pair = (s: LoopQueryWindowOverlapSite) => [
      { ...s, functionIdentity: 'a:b', siteIdentity: 'c' },
      { ...s, functionIdentity: 'a', siteIdentity: 'b:c' },
    ];
    const run = (reverse: boolean) =>
      compareLoopQueryWindowOverlap({
        before: snapshot(...pair(adjacent)),
        after: snapshot(...(reverse ? pair(overlapping).reverse() : pair(overlapping))),
      });
    expect(run(true)).toEqual(run(false));
    expect(run(false).diagnostics).toHaveLength(2);
  });

  it('handles huge logical windows without expanding them when cardinality is unknown', () => {
    const size = 4_000_000_000_000_000;
    const huge = (offset: number) =>
      site(group([page(0, size), page(offset, size)], { cardinality: null }));
    expect(compare(huge(size), huge(1)).diagnostics).toMatchObject([
      {
        after: {
          requestedPositions: 2 * size,
          distinctPositions: size + 1,
          repeatedPositions: size - 1,
        },
      },
    ]);
  });

  it('rejects unsafe endpoints and sums within and across groups', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const large = group([page(0, max)], { cardinality: null });
    expect(() => compare(adjacent, site(group([page(max, 1)])))).toThrow(/unsafe/);
    expect(() =>
      compare(adjacent, site({ ...large, windows: [page(0, max), page(0, 1)] })),
    ).toThrow(/unsafe/);
    expect(() =>
      compare(adjacent, site(large, group([page(0, 1)], { partitionIdentity: 'west' }))),
    ).toThrow(/unsafe/);
  });

  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid counts %s',
    (n) => {
      expect(() => compare(adjacent, site(group([page(n, 1)])))).toThrow();
      expect(() => compare(adjacent, site(group([page(0, n)])))).toThrow();
      expect(() => compare(adjacent, site(group([], { cardinality: n })))).toThrow();
    },
  );

  it('rejects ambiguous identities, malformed inventories and missing observations', () => {
    const invalid = (sites: unknown) => () =>
      compareLoopQueryWindowOverlap({
        before: snapshot(adjacent),
        after: { complete: true, sites: sites as LoopQueryWindowOverlapSite[] },
      });
    for (const sites of [
      null,
      [null],
      [adjacent, adjacent],
      [site(group([]), group([]))],
      [adjacent, { ...adjacent, siteIdentity: 'two', functionName: 'other' }],
      [{ ...adjacent, file: '../items.ts' }],
      [{ ...adjacent, line: 0 }],
      [{ ...adjacent, functionIdentity: ' ' }],
      [{ ...adjacent, siteIdentity: 'x'.repeat(513) }],
      [site(group([], { partitionIdentity: '' }))],
      [site(group([], { orderedResultIdentity: ' ' }))],
      [{ ...adjacent, groups: [{ ...group([]), windows: [{ offset: 1 }] }] }],
      [site(group(new Array(1)))],
    ])
      expect(invalid(sites)).toThrow();
  });

  it('bounds sites, groups and total windows per snapshot', () => {
    expect(() =>
      compareLoopQueryWindowOverlap({
        before: snapshot(),
        after: { complete: true, sites: new Array(10_001) },
      }),
    ).toThrow(/oversized/);
    expect(() => compare(adjacent, { ...adjacent, groups: new Array(10_001) })).toThrow(
      /oversized/,
    );
    const windows = Array(50_001).fill(page(0, 0));
    expect(() =>
      compare(adjacent, site(group(windows), group(windows, { partitionIdentity: 'west' }))),
    ).toThrow(/oversized/);
  });
});
