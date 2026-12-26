import { describe, expect, it } from 'vitest';
import { selectLargePrReviewMode } from '../src/large-pr-policy.js';

describe('selectLargePrReviewMode', () => {
  it.each([
    [9, 10, false, 'full'],
    [10, 10, false, 'full'],
    [11, 10, false, 'summary-only'],
    [11, 10, true, 'full'],
    [0, 0, false, 'full'],
    [1, 0, false, 'summary-only'],
    [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1, false, 'summary-only'],
  ] as const)(
    'selects a mode for %i changed lines, a limit of %i, and explicit trigger %s',
    (changedLines, maxChangedLinesAuto, explicitFullReview, mode) => {
      expect(
        selectLargePrReviewMode({ changedLines, maxChangedLinesAuto, explicitFullReview }),
      ).toBe(mode);
    },
  );

  it.each([undefined, null, 1, 'true', {}, []])(
    'does not treat a non-boolean trigger as authorization for a full oversized review (%s)',
    (trigger) => {
      expect(
        selectLargePrReviewMode({
          changedLines: 11,
          maxChangedLinesAuto: 10,
          explicitFullReview: trigger as boolean,
        }),
      ).toBe('summary-only');
    },
  );

  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects an invalid count or limit (%s), even with an explicit full-review trigger',
    (invalid) => {
      expect(() =>
        selectLargePrReviewMode({
          changedLines: invalid,
          maxChangedLinesAuto: 10,
          explicitFullReview: true,
        }),
      ).toThrow(RangeError);
      expect(() =>
        selectLargePrReviewMode({
          changedLines: 11,
          maxChangedLinesAuto: invalid,
          explicitFullReview: true,
        }),
      ).toThrow(RangeError);
    },
  );
});
