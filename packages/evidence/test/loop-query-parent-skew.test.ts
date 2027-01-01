import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_PARENT_SKEW_VERSION,
  compareLoopQueryParentSkew,
} from '../src/loop-query-parent-skew.js';

const join = (
  joinIdentity: string,
  cardinalities: readonly (number | string | null)[],
  options: {
    readonly kind?: 'left' | 'inner' | 'right' | 'full';
    readonly relationship?: 'one-to-many' | 'one-to-one';
    readonly correlation?: 'independent' | 'unknown';
  } = {},
) => ({
  joinIdentity,
  kind: options.kind ?? ('left' as const),
  relationship: options.relationship ?? ('one-to-many' as const),
  correlation: options.correlation ?? ('independent' as const),
  cardinalities,
});

const site = (
  siteIdentity: string,
  parentIdentities: readonly string[],
  joins: ReturnType<typeof join>[],
  overrides: {
    readonly functionIdentity?: string;
    readonly functionName?: string;
    readonly file?: string;
    readonly line?: number;
  } = {},
) => ({
  functionIdentity: overrides.functionIdentity ?? 'fn-load',
  siteIdentity,
  functionName: overrides.functionName ?? 'loadParents',
  file: overrides.file ?? 'src/parents.ts',
  line: overrides.line ?? 10,
  parentIdentities,
  joins,
});

const snapshot = (sites: ReturnType<typeof site>[], complete = true) => ({
  complete,
  sites,
});

const compare = (
  before: ReturnType<typeof snapshot>,
  after: ReturnType<typeof snapshot>,
  maxRowsPerParent: number | string,
) =>
  compareLoopQueryParentSkew({
    before,
    after,
    maxRowsPerParent,
  });

describe('loop query parent skew', () => {
  it('exposes a single parent crossing the bound when aggregate rows stay unchanged', () => {
    // Before: p1 = 2*2 = 4, p2 = 1*2 = 2, p3 = 1*2 = 2 -> total 8 (bound 5)
    // After:  p1 = 3*2 = 6, p2 = 1*1 = 1, p3 = 1*1 = 1 -> total 8 (bound 5)
    const before = snapshot([
      site('query', ['p1', 'p2', 'p3'], [join('a', [2, 1, 1]), join('b', [2, 2, 2])]),
    ]);
    const after = snapshot([
      site('query', ['p1', 'p2', 'p3'], [join('a', [3, 1, 1]), join('b', [2, 1, 1])], {
        file: 'src/parents.ts',
        line: 14,
      }),
    ]);

    const result = compare(before, after, 5);
    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_PARENT_SKEW_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'parent-skew-exceeded',
          functionIdentity: 'fn-load',
          siteIdentity: 'query',
          functionName: 'loadParents',
          parentIdentity: 'p1',
          maxRowsPerParent: '5',
          beforeParentRows: '4',
          afterParentRows: '6',
          beforeTotalRows: '8',
          afterTotalRows: '8',
          before: { file: 'src/parents.ts', line: 10 },
          after: { file: 'src/parents.ts', line: 14 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports only the newly violating parent for swapped distributions', () => {
    // Before: p1 = 2*1 = 2, p2 = 6*1 = 6 -> total 8
    // After:  p1 = 6*1 = 6, p2 = 2*1 = 2 -> total 8
    const before = snapshot([site('query', ['p1', 'p2'], [join('a', [2, 6]), join('b', [1, 1])])]);
    const after = snapshot([site('query', ['p1', 'p2'], [join('a', [6, 2]), join('b', [1, 1])])]);

    const result = compare(before, after, 5);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'parent-skew-exceeded',
      parentIdentity: 'p1',
      beforeParentRows: '2',
      afterParentRows: '6',
      beforeTotalRows: '8',
      afterTotalRows: '8',
      maxRowsPerParent: '5',
      evidenceLevel: 'model_inferred',
    });
  });

  it('does not emit when maximum changes within budget', () => {
    // Before: p1 = 2*1 = 2, p2 = 3*1 = 3 -> total 5 (max 3 <= 5)
    // After:  p1 = 4*1 = 4, p2 = 1*1 = 1 -> total 5 (max 4 <= 5)
    const before = snapshot([site('query', ['p1', 'p2'], [join('a', [2, 3]), join('b', [1, 1])])]);
    const after = snapshot([site('query', ['p1', 'p2'], [join('a', [4, 1]), join('b', [1, 1])])]);

    expect(compare(before, after, 5)).toEqual({
      validatorVersion: LOOP_QUERY_PARENT_SKEW_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('preserves zero-match rows for left joins and marks inner, right, and full joins inconclusive', () => {
    // Left join: 0 child rows contributes max(1, 0) = 1.
    // Before: p1 = max(1, 0)*max(1, 0) = 1, p2 = 2*1 = 2 -> total 3
    // After:  p1 = 2*1 = 2, p2 = max(1, 0)*max(1, 0) = 1 -> total 3
    const leftBefore = snapshot([
      site(
        'query',
        ['p1', 'p2'],
        [join('a', [0, 2]), join('b', [0, 1], { relationship: 'one-to-one' })],
      ),
    ]);
    const leftAfter = snapshot([
      site(
        'query',
        ['p1', 'p2'],
        [join('a', [2, 0]), join('b', [1, 0], { relationship: 'one-to-one' })],
      ),
    ]);
    expect(compare(leftBefore, leftAfter, 1).diagnostics).toMatchObject([
      {
        code: 'parent-skew-exceeded',
        parentIdentity: 'p1',
        beforeParentRows: '1',
        afterParentRows: '2',
        beforeTotalRows: '3',
        afterTotalRows: '3',
      },
    ]);

    for (const unsupportedKind of ['inner', 'right', 'full'] as const) {
      const innerBefore = snapshot([
        site(
          'query',
          ['p1', 'p2'],
          [join('a', [0, 2], { kind: unsupportedKind }), join('b', [1, 1])],
        ),
      ]);
      const innerAfter = snapshot([
        site(
          'query',
          ['p1', 'p2'],
          [join('a', [2, 0], { kind: unsupportedKind }), join('b', [1, 1])],
        ),
      ]);
      expect(compare(innerBefore, innerAfter, 1)).toEqual({
        validatorVersion: LOOP_QUERY_PARENT_SKEW_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('returns inconclusive for missing factors, unknown correlations, incomplete snapshots, and changed parent sets', () => {
    const valid = snapshot([site('query', ['p1', 'p2'], [join('a', [1, 1]), join('b', [1, 1])])]);

    // Null cardinality (missing factor)
    expect(
      compare(
        valid,
        snapshot([site('query', ['p1', 'p2'], [join('a', [1, null]), join('b', [1, 1])])]),
        2,
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    // Cardinality array length does not cover parents
    expect(
      compare(
        valid,
        snapshot([site('query', ['p1', 'p2'], [join('a', [1]), join('b', [1, 1])])]),
        2,
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    // Unknown correlation
    expect(
      compare(
        snapshot([
          site(
            'query',
            ['p1', 'p2'],
            [join('a', [1, 1], { correlation: 'unknown' }), join('b', [1, 1])],
          ),
        ]),
        valid,
        2,
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    // Incomplete snapshot
    expect(compare(snapshot(valid.sites, false), valid, 2)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    // Different parent identity sets
    expect(
      compare(
        valid,
        snapshot([site('query', ['p1', 'p3'], [join('a', [1, 1]), join('b', [1, 1])])]),
        2,
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('matches parents by stable identity even when parent ordering changes', () => {
    const before = snapshot([site('query', ['p1', 'p2'], [join('a', [2, 1]), join('b', [1, 1])])]);
    const after = snapshot([site('query', ['p2', 'p1'], [join('a', [0, 3]), join('b', [1, 1])])]);
    // Before: p1 = 2, p2 = 1 (total 3). After: p2 = max(1,0)*1 = 1, p1 = 3 (total 4).
    // Total changed, so no unchanged-aggregate skew diagnostic.
    expect(compare(before, after, 2).diagnostics).toEqual([]);

    const afterSwappedSameTotal = snapshot([
      site('query', ['p2', 'p1'], [join('a', [1, 3]), join('b', [1, 1])]),
    ]);
    // Before: p1 = 2, p2 = 2 (total 4) when b is [1, 2]
    const beforeSameTotal = snapshot([
      site('query', ['p1', 'p2'], [join('a', [2, 1]), join('b', [1, 2])]),
    ]);
    expect(compare(beforeSameTotal, afterSwappedSameTotal, 2).diagnostics).toMatchObject([
      {
        code: 'parent-skew-exceeded',
        parentIdentity: 'p1',
        beforeParentRows: '2',
        afterParentRows: '3',
        beforeTotalRows: '4',
        afterTotalRows: '4',
      },
    ]);
  });

  it('rejects duplicate parent identifiers and invalid inputs', () => {
    const dupBefore = snapshot([
      site('query', ['p1', 'p1'], [join('a', [1, 1]), join('b', [1, 1])]),
    ]);
    const valid = snapshot([site('query', ['p1', 'p2'], [join('a', [1, 1]), join('b', [1, 1])])]);
    expect(() => compare(dupBefore, valid, 5)).toThrow(/duplicate.*parent/i);
    expect(() => compare(valid, dupBefore, 5)).toThrow(/duplicate.*parent/i);

    // Invalid maxRowsPerParent
    expect(() => compare(valid, valid, 0)).toThrow();
    expect(() => compare(valid, valid, -1)).toThrow();
    expect(() => compare(valid, valid, '00')).toThrow();
    expect(() => compare(valid, valid, '1.5')).toThrow();

    // Invalid one-to-one cardinality > 1
    expect(() =>
      compare(
        snapshot([
          site('query', ['p1'], [join('a', [2], { relationship: 'one-to-one' }), join('b', [1])]),
        ]),
        snapshot([
          site('query', ['p1'], [join('a', [1], { relationship: 'one-to-one' }), join('b', [1])]),
        ]),
        5,
      ),
    ).toThrow();

    // Contradictory function names
    expect(() =>
      compare(
        snapshot([
          site('q1', ['p1'], [join('a', [1]), join('b', [1])], { functionName: 'foo' }),
          site('q2', ['p1'], [join('a', [1]), join('b', [1])], { functionName: 'bar' }),
        ]),
        valid,
        5,
      ),
    ).toThrow();

    // Duplicate site identities
    expect(() =>
      compare(
        snapshot([
          site('q1', ['p1'], [join('a', [1]), join('b', [1])]),
          site('q1', ['p1'], [join('a', [1]), join('b', [1])]),
        ]),
        valid,
        5,
      ),
    ).toThrow();

    // Duplicate join identities
    expect(() =>
      compare(snapshot([site('q1', ['p1'], [join('a', [1]), join('a', [1])])]), valid, 5),
    ).toThrow();
  });

  it('computes exact large products beyond MAX_SAFE_INTEGER without precision loss', () => {
    // 9007199254740993 * 9007199254740993 = 81129638414606699694542173712649
    const big = '9007199254740993';
    const bigSquare = (BigInt(big) * BigInt(big)).toString();
    const total = (BigInt(bigSquare) + 1n).toString();
    const bound = (BigInt(bigSquare) - 1n).toString();

    const bigBefore = snapshot([
      site('query', ['p1', 'p2'], [join('a', [1, big]), join('b', [1, big])]),
    ]);
    const bigAfter = snapshot([
      site('query', ['p1', 'p2'], [join('a', [big, 1]), join('b', [big, 1])]),
    ]);

    const result = compare(bigBefore, bigAfter, bound);
    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_PARENT_SKEW_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'parent-skew-exceeded',
          functionIdentity: 'fn-load',
          siteIdentity: 'query',
          functionName: 'loadParents',
          parentIdentity: 'p1',
          maxRowsPerParent: bound,
          beforeParentRows: '1',
          afterParentRows: bigSquare,
          beforeTotalRows: total,
          afterTotalRows: total,
          before: { file: 'src/parents.ts', line: 10 },
          after: { file: 'src/parents.ts', line: 10 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('ignores non-retained sites and sites whose join identity set changed', () => {
    const before = snapshot([
      site('old-query', ['p1'], [join('a', [1]), join('b', [1])]),
      site('changed-joins', ['p1'], [join('a', [1]), join('b', [1])]),
    ]);
    const after = snapshot([
      site('new-query', ['p1'], [join('a', [10]), join('b', [10])]),
      site('changed-joins', ['p1'], [join('a', [10]), join('c', [10])]),
    ]);

    expect(compare(before, after, 2)).toEqual({
      validatorVersion: LOOP_QUERY_PARENT_SKEW_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('emits deterministic diagnostics without row contents', () => {
    const before = snapshot([
      site('query', ['p-b', 'p-a', 'p-c'], [join('a', [1, 1, 8]), join('b', [1, 1, 1])]),
    ]);
    const after = snapshot([
      site('query', ['p-b', 'p-a', 'p-c'], [join('a', [4, 4, 2]), join('b', [1, 1, 1])]),
    ]);

    const result = compare(before, after, 3);
    expect(result.status).toBe('complete');
    expect(
      result.diagnostics.map((d) => (d.code === 'parent-skew-exceeded' ? d.parentIdentity : '')),
    ).toEqual(['p-a', 'p-b']);
    for (const diagnostic of result.diagnostics) {
      expect(Object.keys(diagnostic).sort()).toEqual([
        'after',
        'afterParentRows',
        'afterTotalRows',
        'before',
        'beforeParentRows',
        'beforeTotalRows',
        'code',
        'evidenceLevel',
        'functionIdentity',
        'functionName',
        'maxRowsPerParent',
        'parentIdentity',
        'siteIdentity',
      ]);
    }
  });
});
