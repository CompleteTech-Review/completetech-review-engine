export interface ReviewUnitFormulaInputV1 {
  readonly additions: number;
  readonly deletions: number;
  readonly presetDepthFactor: number;
}

export interface ReviewUnitCalculationV1 extends ReviewUnitFormulaInputV1 {
  readonly formulaVersion: 1;
  readonly reviewUnits: number;
}

function validateDiffCount(count: number, name: string): void {
  if (!Number.isSafeInteger(count) || count < 0 || Object.is(count, -0)) {
    throw new RangeError(`${name} must be a nonnegative safe integer and cannot be negative zero`);
  }
}

export function calculateReviewUnitsV1(input: ReviewUnitFormulaInputV1): ReviewUnitCalculationV1 {
  const { additions, deletions, presetDepthFactor } = input;
  validateDiffCount(additions, 'additions');
  validateDiffCount(deletions, 'deletions');

  if (!Number.isSafeInteger(presetDepthFactor) || presetDepthFactor <= 0) {
    throw new RangeError('presetDepthFactor must be a positive safe integer');
  }

  const reviewUnits = (additions + deletions) * presetDepthFactor;
  if (!Number.isSafeInteger(reviewUnits)) {
    throw new RangeError('reviewUnits exceeds the safe integer range');
  }

  return Object.freeze({ formulaVersion: 1, additions, deletions, presetDepthFactor, reviewUnits });
}
