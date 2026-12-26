import { calculateReviewUnitsV1, type ReviewUnitCalculationV1 } from './review-unit-formula.js';

/** Format an already obtained estimate; this does not authorize or start a review. */
export function presentReviewQuote(quote: ReviewUnitCalculationV1, maxChangedLinesAuto: number) {
  if (
    !quote ||
    quote.formulaVersion !== 1 ||
    !Number.isSafeInteger(maxChangedLinesAuto) ||
    maxChangedLinesAuto < 0 ||
    Object.is(maxChangedLinesAuto, -0)
  ) {
    throw new RangeError('Invalid review quote or automatic limit');
  }
  const calculated = calculateReviewUnitsV1(quote);
  if (calculated.reviewUnits !== quote.reviewUnits)
    throw new RangeError('Inconsistent review quote');
  const changedLines = calculated.additions + calculated.deletions;
  const sizeMessage =
    changedLines > maxChangedLinesAuto
      ? 'An explicit trigger is required for a full review of this large pull request.'
      : 'This pull request is within the automatic review size limit.';
  return Object.freeze({
    title: 'Review estimate',
    summary: `Estimated ${calculated.reviewUnits} review units for ${changedLines} changed lines (formula v1). ${sizeMessage}`,
    text: '',
  });
}
