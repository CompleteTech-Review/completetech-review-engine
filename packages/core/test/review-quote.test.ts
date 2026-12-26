import { describe, expect, it } from 'vitest';
import { calculateSnapshotReviewUnitsV1, type ReviewQuoteDiffFile } from '../src/index.js';

describe('snapshot review unit calculation', () => {
  it('sums the admission snapshot file counts and applies the published formula', () => {
    const files = [
      { additions: 7, deletions: 1 },
      { additions: 0, deletions: 2 },
    ] satisfies ReviewQuoteDiffFile[];
    const quote = calculateSnapshotReviewUnitsV1(files, 2);
    expect(quote).toEqual({
      additions: 7,
      deletions: 3,
      presetDepthFactor: 2,
      reviewUnits: 20,
      formulaVersion: 1,
    });
    files[0]!.additions = 50;
    expect(quote.additions).toBe(7);
    expect(Object.isFrozen(quote)).toBe(true);
  });

  it('handles an empty diff', () => {
    expect(calculateSnapshotReviewUnitsV1([], 1).reviewUnits).toBe(0);
  });

  it.each([
    { files: [{ additions: -1, deletions: 1 }] },
    { files: [{ additions: -0, deletions: 1 }] },
    { files: [{ additions: 1.5, deletions: 1 }] },
    {
      files: [
        { additions: Number.MAX_SAFE_INTEGER, deletions: 0 },
        { additions: 1, deletions: 0 },
      ],
    },
    { files: [{ additions: Number.MAX_SAFE_INTEGER, deletions: 1 }] },
  ])('rejects invalid or overflowing counts: $files', ({ files }) => {
    expect(() => calculateSnapshotReviewUnitsV1(files, 1)).toThrow(RangeError);
  });

  it('rejects an invalid factor and product overflow', () => {
    expect(() => calculateSnapshotReviewUnitsV1([], 0)).toThrow(RangeError);
    expect(() =>
      calculateSnapshotReviewUnitsV1([{ additions: Number.MAX_SAFE_INTEGER, deletions: 0 }], 2),
    ).toThrow(RangeError);
  });
});
