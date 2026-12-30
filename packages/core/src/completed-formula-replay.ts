import { calculateReviewUnitsV1, type ReviewUnitCalculationV1 } from './review-unit-formula.js';

/** Revalidates the retained inputs and total for a completed v1 calculation. */
export function readCompletedReviewUnitCalculationV1(value: unknown): ReviewUnitCalculationV1 {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('completed review-unit calculation must be an object');
  }

  const record = value as Record<string, unknown>;
  const formulaVersion = record.formulaVersion;
  const additions = record.additions;
  const deletions = record.deletions;
  const presetDepthFactor = record.presetDepthFactor;
  const reviewUnits = record.reviewUnits;

  if (formulaVersion !== 1) {
    throw new TypeError('unsupported completed review-unit formula version');
  }
  if (
    typeof reviewUnits !== 'number' ||
    !Number.isSafeInteger(reviewUnits) ||
    reviewUnits < 0 ||
    Object.is(reviewUnits, -0)
  ) {
    throw new RangeError('reviewUnits must be a nonnegative safe integer');
  }

  const calculation = calculateReviewUnitsV1({
    additions: additions as number,
    deletions: deletions as number,
    presetDepthFactor: presetDepthFactor as number,
  });
  if (calculation.reviewUnits !== reviewUnits) {
    throw new RangeError('retained reviewUnits does not match formula v1');
  }

  return calculation;
}
