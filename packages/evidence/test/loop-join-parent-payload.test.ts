import { describe, expect, it } from 'vitest';
import {
  compareLoopJoinParentPayload,
  type LoopJoinParentPayloadSite,
} from '../src/loop-join-parent-payload.js';
import type { LoopQueryJoinExpansionJoin } from '../src/loop-query-join-expansion.js';

function join(joinIdentity: string, cardinalities: number[]): LoopQueryJoinExpansionJoin {
  return {
    joinIdentity,
    cardinalities,
    kind: 'left',
    relationship: 'one-to-many',
    correlation: 'independent',
  };
}

function site(overrides: Partial<LoopJoinParentPayloadSite> = {}): LoopJoinParentPayloadSite {
  return {
    functionIdentity: 'load',
    siteIdentity: 'parents',
    functionName: 'loadParents',
    file: 'src/load.ts',
    line: 10,
    joins: [join('items', [0, 0]), join('notes', [0, 0])],
    parentProjectionBytes: [4, 100],
    ...overrides,
  };
}

const snapshot = (...sites: LoopJoinParentPayloadSite[]) => ({ complete: true, sites });
const compare = (
  before: LoopJoinParentPayloadSite,
  after: LoopJoinParentPayloadSite,
  parentCount = 2,
) =>
  compareLoopJoinParentPayload({ before: snapshot(before), after: snapshot(after), parentCount });

const inconclusive = {
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
};

describe('loop join parent payload', () => {
  it('reports a shift to a wider parent even when both revisions return seven rows', () => {
    const before = site({ joins: [join('items', [2, 0]), join('notes', [3, 0])] });
    const after = site({
      file: 'src/moved.ts',
      line: 42,
      joins: [join('notes', [0, 3]), join('items', [0, 2])],
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'duplicated-parent-bytes-increased',
          functionIdentity: 'load',
          siteIdentity: 'parents',
          functionName: 'loadParents',
          before: { file: 'src/load.ts', line: 10, joinedRows: 7, duplicatedParentBytes: 20 },
          after: { file: 'src/moved.ts', line: 42, joinedRows: 7, duplicatedParentBytes: 500 },
          additionalDuplicatedParentBytes: 480,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(compare(after, before).diagnostics).toEqual([]);
  });

  it('keeps empty left sides and excludes one copy for each parent', () => {
    const after = site({ joins: [join('items', [3, 0]), join('notes', [0, 2])] });
    expect(compare(site(), after).diagnostics).toMatchObject([
      {
        before: { joinedRows: 2, duplicatedParentBytes: 0 },
        after: { joinedRows: 5, duplicatedParentBytes: 108 },
      },
    ]);
  });

  it('charges nothing for a single surviving row even if the projection widens', () => {
    const one = site({
      joins: [join('items', [0]), { ...join('notes', [1]), relationship: 'one-to-one' }],
      parentProjectionBytes: [1],
    });
    expect(
      compare(one, { ...one, parentProjectionBytes: [Number.MAX_SAFE_INTEGER] }, 1),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('compares bytes independently of row growth, including zero-width projections', () => {
    const many = site({
      joins: [join('items', [5, 0]), join('notes', [0, 0])],
      parentProjectionBytes: [0, 5],
    });
    const few = site({ joins: [join('items', [2, 0]), join('notes', [0, 0])] });
    expect(compare(many, few).diagnostics).toMatchObject([{ additionalDuplicatedParentBytes: 4 }]);
    expect(compare(few, many).diagnostics).toEqual([]);
  });

  it('orders retained sites deterministically and skips changed functions, sites and joins', () => {
    const expanded = site({ joins: [join('items', [2, 2]), join('notes', [1, 1])] });
    const other = { ...expanded, siteIdentity: 'alpha' };
    const before = snapshot(site(), site({ siteIdentity: 'alpha' }));
    const run = (...sites: LoopJoinParentPayloadSite[]) =>
      compareLoopJoinParentPayload({ before, after: snapshot(...sites), parentCount: 2 });
    expect(run(expanded, other).diagnostics).toMatchObject([
      { siteIdentity: 'alpha' },
      { siteIdentity: 'parents' },
    ]);
    expect(run(other, expanded)).toEqual(run(expanded, other));
    expect(
      run(
        { ...expanded, functionIdentity: 'other' },
        { ...expanded, siteIdentity: 'new' },
        { ...expanded, joins: [join('tags', [2, 2]), join('notes', [1, 1])] },
      ).diagnostics,
    ).toEqual([]);
  });

  it.each([
    [
      'inner join',
      site({ joins: [{ ...join('items', [1, 2]), kind: 'inner' }, join('notes', [0, 0])] }),
    ],
    [
      'unknown correlation',
      site({
        joins: [join('items', [1, 2]), { ...join('notes', [0, 0]), correlation: 'unknown' }],
      }),
    ],
    ['missing cardinality', site({ joins: [join('items', [1]), join('notes', [0, 0])] })],
    ['unknown widths', site({ parentProjectionBytes: null })],
    ['too few widths', site({ parentProjectionBytes: [4] })],
    ['too many widths', site({ parentProjectionBytes: [4, 100, 0] })],
  ] as const)('returns inconclusive for %s on either side', (_, uncertain) => {
    expect(compare(uncertain, site())).toMatchObject(inconclusive);
    expect(compare(site(), uncertain)).toMatchObject(inconclusive);
  });

  it('withholds partial increases when the inventory or alignment is incomplete', () => {
    const before = snapshot(site(), site({ siteIdentity: 'second' }));
    const after = snapshot(
      site({ joins: [join('items', [2, 2]), join('notes', [1, 1])] }),
      site({ siteIdentity: 'second', parentProjectionBytes: null }),
    );
    expect(compareLoopJoinParentPayload({ before, after, parentCount: 2 })).toMatchObject(
      inconclusive,
    );
    expect(
      compareLoopJoinParentPayload({
        before,
        after: { ...before, complete: false },
        parentCount: 2,
      }),
    ).toMatchObject(inconclusive);
    expect(
      compareLoopJoinParentPayload({ before, after: before, parentCount: null }),
    ).toMatchObject(inconclusive);
  });

  it('rejects malformed and oversized widths', () => {
    for (const widths of [
      [-1, 0],
      [0.5, 1],
      [Number.MAX_SAFE_INTEGER + 1, 0],
      Array<number>(2),
      Array<number>(100_001).fill(0),
    ]) {
      expect(() => compare(site(), site({ parentProjectionBytes: widths }))).toThrow(/width/);
    }
  });

  it('bounds the total observation count before join expansion copies the arrays', () => {
    const counts = Array<number>(100_000).fill(0);
    const sites = Array.from({ length: 34 }, (_, index) =>
      site({
        siteIdentity: String(index),
        joins: [join('items', counts), join('notes', counts)],
        parentProjectionBytes: counts,
      }),
    );
    expect(() =>
      compareLoopJoinParentPayload({
        before: snapshot(...sites),
        after: snapshot(),
        parentCount: counts.length,
      }),
    ).toThrow(/oversized/);
  });

  it('rejects byte multiplication and sum overflow even when row counts fit', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const wide = site({
      parentProjectionBytes: [max, 1],
      joins: [join('items', [2, 1]), join('notes', [0, 0])],
    });
    expect(compare(site(), wide).diagnostics).toMatchObject([
      { additionalDuplicatedParentBytes: max },
    ]);
    for (const counts of [
      [3, 1],
      [2, 2],
    ]) {
      expect(() =>
        compare(site(), { ...wide, joins: [join('items', counts), join('notes', [0, 0])] }),
      ).toThrow(/unsafe.*bytes/);
    }
  });

  it('applies join expansion validation even when widths are zero', () => {
    const invalid = site({
      parentProjectionBytes: [0, 0],
      joins: [join('items', [Number.MAX_SAFE_INTEGER, 0]), join('notes', [2, 0])],
    });
    expect(() => compare(site(), invalid)).toThrow(/unsafe.*product/);
    expect(() =>
      compareLoopJoinParentPayload({
        before: snapshot(site(), site()),
        after: snapshot(),
        parentCount: 2,
      }),
    ).toThrow(/duplicate/);
  });
});
