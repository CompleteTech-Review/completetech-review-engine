import { describe, expect, it } from 'vitest';
import {
  checkNestedRetryAmplification,
  NESTED_RETRY_AMPLIFICATION_VERSION,
  type NestedRetryLayer,
} from '../src/nested-retry-amplification.js';

const baseSource = {
  repository: 'repo',
  revision: 'abc123',
  path: 'src/outer.ts',
  line: 10,
};
const middleSource = { ...baseSource, path: 'src/middle.ts', line: 20 };
const innerSource = { ...baseSource, path: 'src/inner.ts', line: 30 };

const makeLayer = (
  source: typeof baseSource | undefined,
  maxAttempts: number | null | undefined,
  retriesWholeNextOperation?: boolean,
): NestedRetryLayer => ({
  policy: {
    ...(source === undefined ? {} : { source }),
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
  },
  ...(retriesWholeNextOperation === undefined ? {} : { retriesWholeNextOperation }),
});

describe('offline nested retry amplification check', () => {
  it('multiplies a three-layer bound chain and reports potential excess at the first exceeding layer', () => {
    const result = checkNestedRetryAmplification({
      totalAttemptBudget: 12,
      layers: [
        makeLayer(baseSource, 3, true),
        makeLayer(middleSource, 5, true),
        makeLayer(innerSource, 2),
      ],
    });

    expect(result.checkerVersion).toBe(NESTED_RETRY_AMPLIFICATION_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('potential-excess');
    expect(result.totalAttemptBudget).toBe('12');
    expect(result.maxPossibleAttempts).toBe('30');
    expect(result.firstExceedingLayerIndex).toBe(1);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'budget-exceeded',
      layerIndex: 1,
      sources: [baseSource, middleSource],
      maxPossibleAttempts: '15',
      totalAttemptBudget: '12',
      evidenceLevel: 'static_tool',
      checkerVersion: NESTED_RETRY_AMPLIFICATION_VERSION,
    });
    expect(result.diagnostics[0]?.message).toMatch(/\bmay\b/i);
    expect(result.diagnostics[0]?.message).not.toMatch(/\b(occurred|happened)\b/i);
  });

  it('allows exact equality with the total attempt budget', () => {
    const result = checkNestedRetryAmplification({
      totalAttemptBudget: 30,
      layers: [
        makeLayer(baseSource, 3, true),
        makeLayer(middleSource, 5, true),
        makeLayer(innerSource, 2),
      ],
    });

    expect(result).toEqual({
      checkerVersion: NESTED_RETRY_AMPLIFICATION_VERSION,
      evidenceLevel: 'static_tool',
      status: 'within-budget',
      totalAttemptBudget: '30',
      maxPossibleAttempts: '30',
      firstExceedingLayerIndex: null,
      diagnostics: [],
    });
  });

  it('treats a single-attempt layer as multiplier 1 (maxAttempts includes initial call)', () => {
    const result = checkNestedRetryAmplification({
      totalAttemptBudget: 6,
      layers: [
        makeLayer(baseSource, 3, true),
        makeLayer(middleSource, 1, true),
        makeLayer(innerSource, 2),
      ],
    });

    expect(result.status).toBe('within-budget');
    expect(result.maxPossibleAttempts).toBe('6');
    expect(result.firstExceedingLayerIndex).toBeNull();
    expect(result.diagnostics).toEqual([]);
  });

  it('reports unbounded retry without producing a clean result', () => {
    const result = checkNestedRetryAmplification({
      totalAttemptBudget: 100,
      layers: [
        makeLayer(baseSource, 2, true),
        makeLayer(middleSource, null, true),
        makeLayer(innerSource, 3),
      ],
    });

    expect(result.status).toBe('potential-excess');
    expect(result.maxPossibleAttempts).toBeNull();
    expect(result.firstExceedingLayerIndex).toBe(1);
    expect(result.diagnostics.map((d) => d.code)).toContain('unbounded-retry');
    expect(result.diagnostics.find((d) => d.code === 'unbounded-retry')).toMatchObject({
      layerIndex: 1,
      sources: [middleSource],
      evidenceLevel: 'static_tool',
      checkerVersion: NESTED_RETRY_AMPLIFICATION_VERSION,
    });
  });

  it('reports a finite layer that already exceeds budget before an unbounded layer', () => {
    const result = checkNestedRetryAmplification({
      totalAttemptBudget: 2,
      layers: [makeLayer(baseSource, 5, true), makeLayer(middleSource, null)],
    });

    expect(result.status).toBe('potential-excess');
    expect(result.maxPossibleAttempts).toBeNull();
    expect(result.firstExceedingLayerIndex).toBe(0);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      'unbounded-retry',
      'budget-exceeded',
    ]);
    expect(result.diagnostics[1]).toMatchObject({
      code: 'budget-exceeded',
      layerIndex: 0,
      sources: [baseSource],
      maxPossibleAttempts: '5',
      totalAttemptBudget: '2',
      evidenceLevel: 'static_tool',
      checkerVersion: NESTED_RETRY_AMPLIFICATION_VERSION,
    });
  });

  it('handles very large finite limits with overflow-safe BigInt arithmetic', () => {
    const huge = Number.MAX_SAFE_INTEGER;
    const expectedProduct = (BigInt(huge) * BigInt(huge) * 2n).toString();
    const expectedStepTwo = (BigInt(huge) * BigInt(huge)).toString();

    const result = checkNestedRetryAmplification({
      totalAttemptBudget: huge,
      layers: [
        makeLayer(baseSource, huge, true),
        makeLayer(middleSource, huge, true),
        makeLayer(innerSource, 2),
      ],
    });

    expect(result.status).toBe('potential-excess');
    expect(result.maxPossibleAttempts).toBe(expectedProduct);
    expect(result.firstExceedingLayerIndex).toBe(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'budget-exceeded',
      layerIndex: 1,
      maxPossibleAttempts: expectedStepTwo,
      totalAttemptBudget: String(huge),
      evidenceLevel: 'static_tool',
      checkerVersion: NESTED_RETRY_AMPLIFICATION_VERSION,
    });
  });

  it('does not produce a clean result for mixed repositories or revisions', () => {
    for (const diff of [{ repository: 'other-repo' }, { revision: 'def456' }]) {
      const other = { ...middleSource, ...diff };
      const result = checkNestedRetryAmplification({
        totalAttemptBudget: 100,
        layers: [makeLayer(baseSource, 2, true), makeLayer(other, 2)],
      });

      expect(result.status).toBe('indeterminate');
      expect(result.maxPossibleAttempts).toBeNull();
      expect(result.firstExceedingLayerIndex).toBeNull();
      expect(result.diagnostics.map((d) => d.code)).toContain('mixed-identity');
      expect(result.diagnostics.find((d) => d.code === 'mixed-identity')).toMatchObject({
        layerIndex: 1,
        sources: [baseSource, other],
        evidenceLevel: 'static_tool',
      });
    }
  });

  it('does not produce a clean result for missing limits, missing sources, or empty chains', () => {
    const missingLimit = checkNestedRetryAmplification({
      totalAttemptBudget: 100,
      layers: [makeLayer(baseSource, 2, true), makeLayer(middleSource, undefined)],
    });
    expect(missingLimit.status).toBe('indeterminate');
    expect(missingLimit.maxPossibleAttempts).toBeNull();
    expect(missingLimit.diagnostics.map((d) => d.code)).toContain('unknown');

    const missingSource = checkNestedRetryAmplification({
      totalAttemptBudget: 100,
      layers: [makeLayer(undefined, 2, true), makeLayer(middleSource, 2)],
    });
    expect(missingSource.status).toBe('indeterminate');
    expect(missingSource.maxPossibleAttempts).toBeNull();
    expect(missingSource.diagnostics.map((d) => d.code)).toContain('unknown');

    const empty = checkNestedRetryAmplification({
      totalAttemptBudget: 10,
      layers: [],
    });
    expect(empty.status).toBe('indeterminate');
    expect(empty.maxPossibleAttempts).toBeNull();
    expect(empty.diagnostics.map((d) => d.code)).toContain('unknown');
  });

  it('does not produce a clean result for unresolved nesting on non-final layers', () => {
    for (const flag of [undefined, false]) {
      const result = checkNestedRetryAmplification({
        totalAttemptBudget: 100,
        layers: [makeLayer(baseSource, 2, flag), makeLayer(middleSource, 2)],
      });

      expect(result.status).toBe('indeterminate');
      expect(result.maxPossibleAttempts).toBeNull();
      expect(result.firstExceedingLayerIndex).toBeNull();
      expect(result.diagnostics.map((d) => d.code)).toContain('unknown');
      expect(result.diagnostics.find((d) => d.code === 'unknown')).toMatchObject({
        layerIndex: 0,
        sources: [baseSource],
        evidenceLevel: 'static_tool',
      });
    }
  });

  it('reports invalid attempt limits without producing a clean result', () => {
    for (const maxAttempts of [0, -1, Infinity, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      const result = checkNestedRetryAmplification({
        totalAttemptBudget: 100,
        layers: [makeLayer(baseSource, maxAttempts)],
      });

      expect(result.status).toBe('indeterminate');
      expect(result.maxPossibleAttempts).toBeNull();
      expect(result.diagnostics.map((d) => d.code)).toContain('invalid-attempt-limit');
    }
  });

  it('rejects malformed inputs and strips extra source fields', () => {
    expect(() => checkNestedRetryAmplification({ totalAttemptBudget: 0, layers: [] })).toThrow(
      'invalid normalized input',
    );
    expect(() => checkNestedRetryAmplification({ totalAttemptBudget: 1.5, layers: [] })).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      checkNestedRetryAmplification({
        totalAttemptBudget: 10,
        layers: Array(1001).fill(makeLayer(baseSource, 1)),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      checkNestedRetryAmplification({
        totalAttemptBudget: 10,
        layers: new Array<NestedRetryLayer>(1),
      }),
    ).toThrow('invalid normalized input');

    const withExtra = { ...baseSource, message: 'private secret detail' };
    const result = checkNestedRetryAmplification({
      totalAttemptBudget: 1,
      layers: [makeLayer(withExtra, 2)],
    });
    expect(JSON.stringify(result)).not.toContain('private secret detail');
  });

  it('is deterministic and does not mutate supplied inputs', () => {
    const input = {
      totalAttemptBudget: 12,
      layers: [
        makeLayer(baseSource, 3, true),
        makeLayer(middleSource, 5, true),
        makeLayer(innerSource, 2),
      ],
    };
    const before = structuredClone(input);
    expect(checkNestedRetryAmplification(input)).toEqual(checkNestedRetryAmplification(input));
    expect(input).toEqual(before);
  });
});
