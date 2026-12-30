import { calculateReviewUnitsV1, type ReviewUnitCalculationV1 } from './review-unit-formula.js';

/** Counts from the validated files in a captured pull-request snapshot. */
export interface ReviewQuoteDiffFile {
  readonly additions: number;
  readonly deletions: number;
}

/** Arithmetic only: callers must establish snapshot authority, preset mapping and pricing. */
export function calculateSnapshotReviewUnitsV1(
  files: readonly ReviewQuoteDiffFile[],
  presetDepthFactor: number,
): ReviewUnitCalculationV1 {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    const fileAdditions = file.additions;
    const fileDeletions = file.deletions;
    for (const value of [fileAdditions, fileDeletions]) {
      if (!Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) {
        throw new RangeError('Diff counts must be nonnegative safe integers');
      }
    }
    additions += fileAdditions;
    deletions += fileDeletions;
    if (!Number.isSafeInteger(additions) || !Number.isSafeInteger(deletions)) {
      throw new RangeError('Diff counts exceed the safe integer range');
    }
  }
  return calculateReviewUnitsV1({ additions, deletions, presetDepthFactor });
}
