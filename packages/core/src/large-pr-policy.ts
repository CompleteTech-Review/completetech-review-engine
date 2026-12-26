export interface LargePrPolicyInput {
  readonly changedLines: number;
  readonly maxChangedLinesAuto: number;
  readonly explicitFullReview: boolean;
}

/**
 * Select a review mode using a precomputed changed-line count and a trusted trigger decision.
 * This policy does not recognize commands or authorize or run reviews.
 */
export function selectLargePrReviewMode({
  changedLines,
  maxChangedLinesAuto,
  explicitFullReview,
}: LargePrPolicyInput): 'summary-only' | 'full' {
  if (!Number.isSafeInteger(changedLines) || changedLines < 0) {
    throw new RangeError('changedLines must be a nonnegative safe integer');
  }
  if (!Number.isSafeInteger(maxChangedLinesAuto) || maxChangedLinesAuto < 0) {
    throw new RangeError('maxChangedLinesAuto must be a nonnegative safe integer');
  }

  return changedLines > maxChangedLinesAuto && explicitFullReview !== true
    ? 'summary-only'
    : 'full';
}
