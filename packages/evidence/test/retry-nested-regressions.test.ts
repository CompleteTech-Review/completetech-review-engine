import { describe, expect, it } from 'vitest';
import {
  compareRetryNestedRegressions,
  RETRY_NESTED_REGRESSIONS_VERSION,
  type NestedRetryOperationPair,
} from '../src/retry-nested-regressions.js';
import type { NestedRetryLayer } from '../src/nested-retry-amplification.js';

const baseOuter = {
  repository: 'repo',
  revision: 'base123',
  path: 'src/outer.ts',
  line: 10,
};
const baseInner = { ...baseOuter, path: 'src/inner.ts', line: 25 };
const headOuter = { ...baseOuter, revision: 'head456' };
const headInner = { ...baseInner, revision: 'head456' };

const makeLayer = (
  source: typeof baseOuter | undefined,
  maxAttempts: number | null | undefined,
  retriesWholeNextOperation?: boolean,
): NestedRetryLayer => ({
  policy: {
    ...(source === undefined ? {} : { source }),
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
  },
  ...(retriesWholeNextOperation === undefined ? {} : { retriesWholeNextOperation }),
});

describe('nested retry amplification regressions across revisions', () => {
  it('detects newly excessive chains caused by adding an outer retry layer and preserves provenance', () => {
    const result = compareRetryNestedRegressions({
      pairs: [
        {
          operationId: 'checkout.charge',
          base: {
            operationId: 'checkout.charge',
            totalAttemptBudget: 8,
            layers: [makeLayer(baseInner, 4)],
          },
          head: {
            operationId: 'checkout.charge',
            totalAttemptBudget: 8,
            layers: [makeLayer(headOuter, 3, true), makeLayer(headInner, 4)],
          },
        },
      ],
    });

    expect(result.checkerVersion).toBe(RETRY_NESTED_REGRESSIONS_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.summary).toEqual({
      total: 1,
      newlyExcessive: 1,
      persistentExcess: 0,
      recovered: 0,
      transitionedToUnknown: 0,
      indeterminate: 0,
      withinBudget: 0,
    });

    const comparison = result.comparisons[0]!;
    expect(comparison.operationId).toBe('checkout.charge');
    expect(comparison.classification).toBe('newly-excessive');
    expect(comparison.totalAttemptBudget).toBe('8');
    expect(comparison.attemptProductComparison).toBe('increased');
    expect(comparison.attemptProductDelta).toBe('8');
    expect(comparison.base?.status).toBe('within-budget');
    expect(comparison.base?.maxPossibleAttempts).toBe('4');
    expect(comparison.head?.status).toBe('potential-excess');
    expect(comparison.head?.maxPossibleAttempts).toBe('12');
    expect(comparison.head?.firstExceedingLayerIndex).toBe(1);
    expect(comparison.head?.diagnostics[0]?.sources).toEqual([headOuter, headInner]);
  });

  it('detects newly excessive chains caused by changing one inner retry limit', () => {
    const result = compareRetryNestedRegressions({
      pairs: [
        {
          operationId: 'orders.submit',
          base: {
            operationId: 'orders.submit',
            totalAttemptBudget: 6,
            layers: [makeLayer(baseOuter, 3, true), makeLayer(baseInner, 2)],
          },
          head: {
            operationId: 'orders.submit',
            totalAttemptBudget: 6,
            layers: [makeLayer(headOuter, 3, true), makeLayer(headInner, 4)],
          },
        },
      ],
    });

    const comparison = result.comparisons[0]!;
    expect(comparison.classification).toBe('newly-excessive');
    expect(comparison.attemptProductComparison).toBe('increased');
    expect(comparison.attemptProductDelta).toBe('6');
    expect(comparison.base?.maxPossibleAttempts).toBe('6');
    expect(comparison.head?.maxPossibleAttempts).toBe('12');
    expect(comparison.head?.firstExceedingLayerIndex).toBe(1);
  });

  it('treats exact equality at the total attempt budget as within-budget and reports recovery to exact equality', () => {
    const result = compareRetryNestedRegressions({
      pairs: [
        {
          operationId: 'exact.stay',
          base: {
            operationId: 'exact.stay',
            totalAttemptBudget: 6,
            layers: [makeLayer(baseOuter, 2, true), makeLayer(baseInner, 2)],
          },
          head: {
            operationId: 'exact.stay',
            totalAttemptBudget: 6,
            layers: [makeLayer(headOuter, 3, true), makeLayer(headInner, 2)],
          },
        },
        {
          operationId: 'exact.recover',
          base: {
            operationId: 'exact.recover',
            totalAttemptBudget: 6,
            layers: [makeLayer(baseOuter, 3, true), makeLayer(baseInner, 3)],
          },
          head: {
            operationId: 'exact.recover',
            totalAttemptBudget: 6,
            layers: [makeLayer(headOuter, 3, true), makeLayer(headInner, 2)],
          },
        },
      ],
    });

    expect(result.summary).toMatchObject({
      total: 2,
      withinBudget: 1,
      recovered: 1,
      newlyExcessive: 0,
    });
    expect(result.comparisons[0]).toMatchObject({
      operationId: 'exact.recover',
      classification: 'recovered',
      attemptProductComparison: 'decreased',
      attemptProductDelta: '-3',
    });
    expect(result.comparisons[1]).toMatchObject({
      operationId: 'exact.stay',
      classification: 'within-budget',
      attemptProductComparison: 'increased',
      attemptProductDelta: '2',
    });
  });

  it('reports persistent excess when both revisions exceed the budget', () => {
    const result = compareRetryNestedRegressions({
      pairs: [
        {
          operationId: 'billing.sync',
          base: {
            operationId: 'billing.sync',
            totalAttemptBudget: 4,
            layers: [makeLayer(baseOuter, 3, true), makeLayer(baseInner, 2)],
          },
          head: {
            operationId: 'billing.sync',
            totalAttemptBudget: 4,
            layers: [makeLayer(headOuter, 3, true), makeLayer(headInner, 3)],
          },
        },
      ],
    });

    const comparison = result.comparisons[0]!;
    expect(result.summary.persistentExcess).toBe(1);
    expect(comparison.classification).toBe('persistent-excess');
    expect(comparison.attemptProductComparison).toBe('increased');
    expect(comparison.attemptProductDelta).toBe('3');
    expect(comparison.base?.diagnostics[0]?.sources).toEqual([baseOuter, baseInner]);
    expect(comparison.head?.diagnostics[0]?.sources).toEqual([headOuter, headInner]);
  });

  it('handles unbounded attempts across regression, persistence, and recovery', () => {
    const result = compareRetryNestedRegressions({
      pairs: [
        {
          operationId: 'unbounded.new',
          base: {
            operationId: 'unbounded.new',
            totalAttemptBudget: 10,
            layers: [makeLayer(baseOuter, 2, true), makeLayer(baseInner, 2)],
          },
          head: {
            operationId: 'unbounded.new',
            totalAttemptBudget: 10,
            layers: [makeLayer(headOuter, 2, true), makeLayer(headInner, null)],
          },
        },
        {
          operationId: 'unbounded.persist',
          base: {
            operationId: 'unbounded.persist',
            totalAttemptBudget: 10,
            layers: [makeLayer(baseOuter, null)],
          },
          head: {
            operationId: 'unbounded.persist',
            totalAttemptBudget: 10,
            layers: [makeLayer(headOuter, null)],
          },
        },
        {
          operationId: 'unbounded.recover',
          base: {
            operationId: 'unbounded.recover',
            totalAttemptBudget: 10,
            layers: [makeLayer(baseOuter, null)],
          },
          head: {
            operationId: 'unbounded.recover',
            totalAttemptBudget: 10,
            layers: [makeLayer(headOuter, 5)],
          },
        },
      ],
    });

    expect(result.comparisons.map((c) => [c.operationId, c.classification])).toEqual([
      ['unbounded.new', 'newly-excessive'],
      ['unbounded.persist', 'persistent-excess'],
      ['unbounded.recover', 'recovered'],
    ]);
    for (const comparison of result.comparisons) {
      expect(comparison.attemptProductComparison).toBe('unknown');
      expect(comparison.attemptProductDelta).toBeNull();
    }
    expect(result.comparisons[0]?.head?.diagnostics[0]?.code).toBe('unbounded-retry');
  });

  it('refuses to compare mismatched operation IDs or differing total attempt budgets', () => {
    const result = compareRetryNestedRegressions({
      pairs: [
        {
          operationId: 'op.mismatch',
          base: {
            operationId: 'op.a',
            totalAttemptBudget: 10,
            layers: [makeLayer(baseOuter, 2)],
          },
          head: {
            operationId: 'op.b',
            totalAttemptBudget: 10,
            layers: [makeLayer(headOuter, 2)],
          },
        },
        {
          operationId: 'op.budget',
          base: {
            operationId: 'op.budget',
            totalAttemptBudget: 10,
            layers: [makeLayer(baseOuter, 2)],
          },
          head: {
            operationId: 'op.budget',
            totalAttemptBudget: 12,
            layers: [makeLayer(headOuter, 2)],
          },
        },
      ],
    });

    expect(result.summary.indeterminate).toBe(2);
    expect(result.comparisons[0]).toMatchObject({
      operationId: 'op.budget',
      classification: 'indeterminate',
      reason: 'budget-mismatch',
      totalAttemptBudget: null,
      base: null,
      head: null,
      attemptProductComparison: 'unknown',
      attemptProductDelta: null,
    });
    expect(result.comparisons[1]).toMatchObject({
      operationId: 'op.mismatch',
      classification: 'indeterminate',
      reason: 'operation-mismatch',
      totalAttemptBudget: null,
      base: null,
      head: null,
      attemptProductComparison: 'unknown',
      attemptProductDelta: null,
    });
  });

  it('reports transitions to unknown for unconfirmed retry scope and keeps uncertainty separate from recovery', () => {
    const result = compareRetryNestedRegressions({
      pairs: [
        {
          operationId: 'scope.from-within',
          base: {
            operationId: 'scope.from-within',
            totalAttemptBudget: 10,
            layers: [makeLayer(baseOuter, 2, true), makeLayer(baseInner, 2)],
          },
          head: {
            operationId: 'scope.from-within',
            totalAttemptBudget: 10,
            layers: [makeLayer(headOuter, 2, false), makeLayer(headInner, 2)],
          },
        },
        {
          operationId: 'scope.from-excess',
          base: {
            operationId: 'scope.from-excess',
            totalAttemptBudget: 4,
            layers: [makeLayer(baseOuter, 3, true), makeLayer(baseInner, 2)],
          },
          head: {
            operationId: 'scope.from-excess',
            totalAttemptBudget: 4,
            layers: [makeLayer(headOuter, 3), makeLayer(headInner, 2)],
          },
        },
        {
          operationId: 'scope.unknown-base',
          base: {
            operationId: 'scope.unknown-base',
            totalAttemptBudget: 10,
            layers: [makeLayer(baseOuter, 2), makeLayer(baseInner, 2)],
          },
          head: {
            operationId: 'scope.unknown-base',
            totalAttemptBudget: 10,
            layers: [makeLayer(headOuter, 2, true), makeLayer(headInner, 2)],
          },
        },
      ],
    });

    expect(result.summary).toMatchObject({
      total: 3,
      transitionedToUnknown: 2,
      indeterminate: 1,
      recovered: 0,
    });
    expect(result.comparisons[0]).toMatchObject({
      operationId: 'scope.from-excess',
      classification: 'transition-to-unknown',
    });
    expect(result.comparisons[1]).toMatchObject({
      operationId: 'scope.from-within',
      classification: 'transition-to-unknown',
    });
    expect(result.comparisons[2]).toMatchObject({
      operationId: 'scope.unknown-base',
      classification: 'indeterminate',
      reason: 'unconfirmed-base',
    });
  });

  it('compares exact attempt products without IEEE 754 rounding', () => {
    const huge = Number.MAX_SAFE_INTEGER;
    const baseProduct = BigInt(huge) * BigInt(huge - 1);
    const headProduct = BigInt(huge) * BigInt(huge);

    const result = compareRetryNestedRegressions({
      pairs: [
        {
          operationId: 'bigint.exact',
          base: {
            operationId: 'bigint.exact',
            totalAttemptBudget: huge,
            layers: [makeLayer(baseOuter, huge, true), makeLayer(baseInner, huge - 1)],
          },
          head: {
            operationId: 'bigint.exact',
            totalAttemptBudget: huge,
            layers: [makeLayer(headOuter, huge, true), makeLayer(headInner, huge)],
          },
        },
      ],
    });

    const comparison = result.comparisons[0]!;
    expect(comparison.classification).toBe('persistent-excess');
    expect(comparison.base?.maxPossibleAttempts).toBe(baseProduct.toString());
    expect(comparison.head?.maxPossibleAttempts).toBe(headProduct.toString());
    expect(comparison.attemptProductComparison).toBe('increased');
    expect(comparison.attemptProductDelta).toBe(BigInt(huge).toString());
  });

  it('redacts unrelated input details and orders comparisons deterministically without mutating inputs', () => {
    const secretPair = {
      operationId: 'z.op',
      extraNote: 'secret-pair-token',
      base: {
        operationId: 'z.op',
        totalAttemptBudget: 4,
        debugDump: 'secret-base-dump',
        layers: [
          {
            policy: {
              source: { ...baseOuter, snippet: 'secret-base-snippet' },
              maxAttempts: 2,
              rawConfig: 'secret-base-config',
            },
            note: 'secret-layer-note',
          },
        ],
      },
      head: {
        operationId: 'z.op',
        totalAttemptBudget: 4,
        debugDump: 'secret-head-dump',
        layers: [
          {
            policy: {
              source: { ...headOuter, snippet: 'secret-head-snippet' },
              maxAttempts: 5,
              rawConfig: 'secret-head-config',
            },
            note: 'secret-layer-note',
          },
        ],
      },
    } as unknown as NestedRetryOperationPair;

    const input = {
      pairs: [
        secretPair,
        {
          operationId: 'a.op',
          base: {
            operationId: 'a.op',
            totalAttemptBudget: 4,
            layers: [makeLayer(baseOuter, 2)],
          },
          head: {
            operationId: 'a.op',
            totalAttemptBudget: 4,
            layers: [makeLayer(headOuter, 2)],
          },
        },
      ],
    };

    const before = structuredClone(input);
    const result = compareRetryNestedRegressions(input);
    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain('secret-');
    expect(result.comparisons.map((c) => c.operationId)).toEqual(['a.op', 'z.op']);
    expect(compareRetryNestedRegressions(input)).toEqual(result);
    expect(input).toEqual(before);
  });

  it('rejects malformed, duplicate, sparse, and oversized inputs', () => {
    expect(() =>
      compareRetryNestedRegressions({
        pairs: [
          {
            operationId: 'dup',
            base: { operationId: 'dup', totalAttemptBudget: 2, layers: [] },
            head: { operationId: 'dup', totalAttemptBudget: 2, layers: [] },
          },
          {
            operationId: 'dup',
            base: { operationId: 'dup', totalAttemptBudget: 2, layers: [] },
            head: { operationId: 'dup', totalAttemptBudget: 2, layers: [] },
          },
        ],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareRetryNestedRegressions({
        pairs: new Array<NestedRetryOperationPair>(1),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareRetryNestedRegressions({
        pairs: Array(1001).fill({
          operationId: 'op',
          base: { operationId: 'op', totalAttemptBudget: 2, layers: [] },
          head: { operationId: 'op', totalAttemptBudget: 2, layers: [] },
        }),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareRetryNestedRegressions({
        pairs: [
          {
            operationId: 'bad.budget',
            base: { operationId: 'bad.budget', totalAttemptBudget: 0, layers: [] },
            head: { operationId: 'bad.budget', totalAttemptBudget: 0, layers: [] },
          },
        ],
      }),
    ).toThrow('invalid normalized input');
  });
});
