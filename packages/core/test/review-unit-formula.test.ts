import { describe, expect, it } from 'vitest';
import { calculateReviewUnitsV1 } from '../src/review-unit-formula.js';

const max = Number.MAX_SAFE_INTEGER;

describe('review-unit formula v1', () => {
  it.each([
    { additions: 0, deletions: 0, presetDepthFactor: 3, reviewUnits: 0 },
    { additions: 5, deletions: 2, presetDepthFactor: 1, reviewUnits: 7 },
    { additions: 5, deletions: 2, presetDepthFactor: 3, reviewUnits: 21 },
    { additions: 7, deletions: 3, presetDepthFactor: 2, reviewUnits: 20 },
    { additions: 0, deletions: 2, presetDepthFactor: 2, reviewUnits: 4 },
    { additions: max - 1, deletions: 1, presetDepthFactor: 1, reviewUnits: max },
    {
      additions: (max - 1) / 2,
      deletions: 0,
      presetDepthFactor: 2,
      reviewUnits: max - 1,
    },
  ])(
    'calculates $reviewUnits units for ($additions + $deletions) × $presetDepthFactor',
    ({ reviewUnits, ...input }) => {
      const result = calculateReviewUnitsV1(input);
      const repeated = calculateReviewUnitsV1(input);

      expect(result).toEqual({ formulaVersion: 1, ...input, reviewUnits });
      expect(repeated).toEqual(result);
      expect(repeated).not.toBe(result);
    },
  );

  it('returns a frozen snapshot detached from the input', () => {
    const input = { additions: 5, deletions: 2, presetDepthFactor: 3 };
    const result = calculateReviewUnitsV1(input);

    expect(Object.isFrozen(result)).toBe(true);
    input.additions = 10;
    input.deletions = 1;
    input.presetDepthFactor = 2;

    expect(result).toEqual({
      formulaVersion: 1,
      additions: 5,
      deletions: 2,
      presetDepthFactor: 3,
      reviewUnits: 21,
    });
  });

  it.each(['additions', 'deletions', 'presetDepthFactor'] as const)(
    'rejects invalid numeric values for %s',
    (field) => {
      for (const invalid of [-1, -0, 0.5, Number.NaN, Infinity, -Infinity, max + 1]) {
        const input = { additions: 5, deletions: 2, presetDepthFactor: 3, [field]: invalid };
        expect(() => calculateReviewUnitsV1(input)).toThrow(RangeError);
      }
    },
  );

  it.each([
    { additions: 0, deletions: 0, presetDepthFactor: 0 },
    { additions: max, deletions: 1, presetDepthFactor: 1 },
    { additions: max, deletions: 0, presetDepthFactor: 2 },
  ])('rejects a zero factor or unsafe arithmetic for %o', (input) => {
    expect(() => calculateReviewUnitsV1(input)).toThrow(RangeError);
  });
});
