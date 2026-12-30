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

  it('reads each file count once and uses the validated values for the totals', () => {
    let additionsReads = 0;
    let deletionsReads = 0;
    const changingFile = {
      get additions() {
        additionsReads += 1;
        return additionsReads === 1 ? 8 : -7;
      },
      get deletions() {
        deletionsReads += 1;
        return deletionsReads === 1 ? 2 : Number.MAX_SAFE_INTEGER;
      },
    };

    const quote = calculateSnapshotReviewUnitsV1(
      [changingFile, { additions: 10, deletions: 3 }],
      1,
    );

    expect(quote).toEqual({
      additions: 18,
      deletions: 5,
      presetDepthFactor: 1,
      reviewUnits: 23,
      formulaVersion: 1,
    });
    expect(additionsReads).toBe(1);
    expect(deletionsReads).toBe(1);
  });

  it('rejects an invalid first read even when a later read would be valid', () => {
    let reads = 0;
    const file = {
      get additions() {
        reads += 1;
        return reads === 1 ? -1 : 4;
      },
      deletions: 0,
    };

    expect(() => calculateSnapshotReviewUnitsV1([file], 1)).toThrow(RangeError);
    expect(reads).toBe(1);
  });

  it('keeps a quote detached from an ordinary frozen snapshot', () => {
    const files = Object.freeze([
      Object.freeze({ additions: 6, deletions: 2 }),
      Object.freeze({ additions: 1, deletions: 3 }),
    ]);

    const quote = calculateSnapshotReviewUnitsV1(files, 2);

    expect(quote).toEqual({
      additions: 7,
      deletions: 5,
      presetDepthFactor: 2,
      reviewUnits: 24,
      formulaVersion: 1,
    });
    expect(Object.isFrozen(quote)).toBe(true);
    expect(files).toEqual([
      { additions: 6, deletions: 2 },
      { additions: 1, deletions: 3 },
    ]);
  });

  it.each([
    { files: [{ additions: -1, deletions: 1 }] },
    { files: [{ additions: -0, deletions: 1 }] },
    { files: [{ additions: 1.5, deletions: 1 }] },
    {
      files: [
        { additions: Number.MAX_SAFE_INTEGER - 1, deletions: 0 },
        { additions: 1, deletions: 0 },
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
