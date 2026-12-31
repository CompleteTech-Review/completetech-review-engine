import { describe, expect, it } from 'vitest';
import { readCompletedReviewUnitCalculationV1 } from '../src/completed-formula-replay.js';
import { calculateSnapshotReviewUnitsV1, type ReviewQuoteDiffFile } from '../src/index.js';

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

interface OracleCalculationV1 {
  readonly formulaVersion: 1;
  readonly additions: bigint;
  readonly deletions: bigint;
  readonly presetDepthFactor: bigint;
  readonly reviewUnits: bigint;
}

function oracleV1(
  files: readonly ReviewQuoteDiffFile[],
  presetDepthFactor: number,
): OracleCalculationV1 {
  let additions = 0n;
  let deletions = 0n;
  for (const file of files) {
    additions += BigInt(file.additions);
    deletions += BigInt(file.deletions);
  }
  const factor = BigInt(presetDepthFactor);
  return {
    formulaVersion: 1,
    additions,
    deletions,
    presetDepthFactor: factor,
    reviewUnits: (additions + deletions) * factor,
  };
}

function roundTrip(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

function toNumbers(oracle: OracleCalculationV1) {
  return {
    formulaVersion: 1 as const,
    additions: Number(oracle.additions),
    deletions: Number(oracle.deletions),
    presetDepthFactor: Number(oracle.presetDepthFactor),
    reviewUnits: Number(oracle.reviewUnits),
  };
}

function buildGeneratedMatrix(): ReadonlyArray<{
  readonly name: string;
  readonly files: readonly ReviewQuoteDiffFile[];
  readonly presetDepthFactor: number;
}> {
  const filePatterns: ReadonlyArray<{
    readonly label: string;
    readonly files: readonly ReviewQuoteDiffFile[];
  }> = [
    { label: 'empty', files: [] },
    { label: 'zero-single', files: [{ additions: 0, deletions: 0 }] },
    { label: 'add-only-1', files: [{ additions: 17, deletions: 0 }] },
    { label: 'del-only-1', files: [{ additions: 0, deletions: 19 }] },
    { label: 'balanced-1', files: [{ additions: 8, deletions: 8 }] },
    {
      label: 'split-2-asymmetric',
      files: [
        { additions: 12, deletions: 1 },
        { additions: 0, deletions: 7 },
      ],
    },
    {
      label: 'split-3-mixed',
      files: [
        { additions: 5, deletions: 0 },
        { additions: 0, deletions: 9 },
        { additions: 4, deletions: 6 },
      ],
    },
    {
      label: 'split-5-with-zeros',
      files: [
        { additions: 0, deletions: 0 },
        { additions: 11, deletions: 2 },
        { additions: 3, deletions: 14 },
        { additions: 0, deletions: 5 },
        { additions: 6, deletions: 0 },
      ],
    },
  ];
  const factors = [1, 2, 3, 5, 7, 10] as const;

  const matrix: Array<{
    readonly name: string;
    readonly files: readonly ReviewQuoteDiffFile[];
    readonly presetDepthFactor: number;
  }> = [];
  for (const pattern of filePatterns) {
    for (const presetDepthFactor of factors) {
      matrix.push({
        name: `${pattern.label}-x${presetDepthFactor}`,
        files: pattern.files,
        presetDepthFactor,
      });
    }
  }
  return matrix;
}

describe('snapshot to completed replay round trip (v1)', () => {
  const matrix = buildGeneratedMatrix();

  it('matches an independent BigInt oracle across a bounded matrix of splits and factors', () => {
    for (const entry of matrix) {
      const expected = oracleV1(entry.files, entry.presetDepthFactor);
      expect(expected.additions <= MAX_SAFE, entry.name).toBe(true);
      expect(expected.deletions <= MAX_SAFE, entry.name).toBe(true);
      expect(expected.reviewUnits <= MAX_SAFE, entry.name).toBe(true);

      const calculated = calculateSnapshotReviewUnitsV1(entry.files, entry.presetDepthFactor);
      const serialized = roundTrip(calculated);
      const replayed = readCompletedReviewUnitCalculationV1(serialized);

      const expectedNumbers = toNumbers(expected);
      expect(calculated, entry.name).toEqual(expectedNumbers);
      expect(replayed, entry.name).toEqual(expectedNumbers);
      expect(replayed, entry.name).toEqual(calculated);
      expect(Object.isFrozen(calculated), entry.name).toBe(true);
      expect(Object.isFrozen(replayed), entry.name).toBe(true);
      expect(replayed, entry.name).not.toBe(serialized);
    }
  });

  describe('safe-integer product boundaries', () => {
    const boundaryFactors = [1, 2, 3, 4, 5, 7, 9, 10, 16, 100] as const;

    it.each(boundaryFactors)(
      'accepts the last safe product and rejects the first unsafe product for factor %i',
      (factor) => {
        const bigFactor = BigInt(factor);
        const lastSafeSum = MAX_SAFE / bigFactor;
        const firstAdditions = lastSafeSum / 2n;
        const firstDeletions = lastSafeSum - firstAdditions;
        const safeFiles: readonly ReviewQuoteDiffFile[] = [
          { additions: Number(firstAdditions), deletions: 0 },
          { additions: 0, deletions: Number(firstDeletions) },
        ];

        const safeOracle = oracleV1(safeFiles, factor);
        expect(safeOracle.reviewUnits <= MAX_SAFE).toBe(true);
        expect(safeOracle.reviewUnits + bigFactor > MAX_SAFE).toBe(true);

        const calculated = calculateSnapshotReviewUnitsV1(safeFiles, factor);
        const replayed = readCompletedReviewUnitCalculationV1(roundTrip(calculated));
        expect(replayed).toEqual(toNumbers(safeOracle));

        const unsafeFiles: readonly ReviewQuoteDiffFile[] = [
          { additions: Number(firstAdditions), deletions: 0 },
          { additions: 1, deletions: Number(firstDeletions) },
        ];
        const unsafeOracle = oracleV1(unsafeFiles, factor);
        expect(unsafeOracle.reviewUnits > MAX_SAFE).toBe(true);
        expect(() => calculateSnapshotReviewUnitsV1(unsafeFiles, factor)).toThrow(RangeError);

        const fabricated = {
          formulaVersion: 1,
          additions: Number(unsafeOracle.additions),
          deletions: Number(unsafeOracle.deletions),
          presetDepthFactor: factor,
          reviewUnits: Number.MAX_SAFE_INTEGER,
        };
        expect(() => readCompletedReviewUnitCalculationV1(roundTrip(fabricated))).toThrow(
          RangeError,
        );
      },
    );
  });

  describe('overflow caused only by combining individually safe files', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const thirdSafeSum = MAX_SAFE / 3n;
    const perFileForFactor3 = Number(thirdSafeSum / 2n + 1n);

    it.each([
      {
        name: 'additions total overflows across two safe files',
        files: [
          { additions: max, deletions: 0 },
          { additions: 1, deletions: 0 },
        ],
        factor: 1,
      },
      {
        name: 'deletions total overflows across two safe files',
        files: [
          { additions: 0, deletions: max - 1 },
          { additions: 0, deletions: 2 },
        ],
        factor: 1,
      },
      {
        name: 'additions + deletions sum overflows across three safe files',
        files: [
          { additions: max - 1, deletions: 0 },
          { additions: 1, deletions: 0 },
          { additions: 0, deletions: 1 },
        ],
        factor: 1,
      },
      {
        name: 'product overflows for factor 3 even though each file product is safe',
        files: [
          { additions: perFileForFactor3, deletions: 0 },
          { additions: perFileForFactor3, deletions: 0 },
        ],
        factor: 3,
      },
    ])('rejects $name', ({ files, factor }) => {
      for (const file of files) {
        const single = oracleV1([file], factor);
        expect(single.additions <= MAX_SAFE).toBe(true);
        expect(single.deletions <= MAX_SAFE).toBe(true);
        expect(single.reviewUnits <= MAX_SAFE).toBe(true);
        expect(() => calculateSnapshotReviewUnitsV1([file], factor)).not.toThrow();
      }

      const combined = oracleV1(files, factor);
      const overflows =
        combined.additions > MAX_SAFE ||
        combined.deletions > MAX_SAFE ||
        combined.reviewUnits > MAX_SAFE;
      expect(overflows).toBe(true);

      expect(() => calculateSnapshotReviewUnitsV1(files, factor)).toThrow(RangeError);
    });
  });

  it('preserves counts and units when the same diff is repartitioned', () => {
    const partitions: ReadonlyArray<readonly ReviewQuoteDiffFile[]> = [
      [{ additions: 15, deletions: 9 }],
      [
        { additions: 15, deletions: 0 },
        { additions: 0, deletions: 9 },
      ],
      [
        { additions: 1, deletions: 4 },
        { additions: 0, deletions: 0 },
        { additions: 9, deletions: 2 },
        { additions: 5, deletions: 3 },
      ],
      [
        { additions: 5, deletions: 3 },
        { additions: 9, deletions: 2 },
        { additions: 0, deletions: 0 },
        { additions: 1, deletions: 4 },
      ],
    ];

    for (const factor of [1, 2, 4, 7] as const) {
      const baselineOracle = oracleV1(partitions[0]!, factor);
      const baseline = readCompletedReviewUnitCalculationV1(
        roundTrip(calculateSnapshotReviewUnitsV1(partitions[0]!, factor)),
      );
      expect(baseline).toEqual(toNumbers(baselineOracle));

      for (const files of partitions.slice(1)) {
        const replayed = readCompletedReviewUnitCalculationV1(
          roundTrip(calculateSnapshotReviewUnitsV1(files, factor)),
        );
        expect(replayed).toEqual(baseline);
      }
    }
  });

  it('isolates retained replay from later mutations to caller inputs and factors', () => {
    const files: ReviewQuoteDiffFile[] = [
      { additions: 6, deletions: 2 },
      { additions: 3, deletions: 4 },
    ];
    let presetDepthFactor = 3;
    const expected = toNumbers(oracleV1(files, presetDepthFactor));

    const calculated = calculateSnapshotReviewUnitsV1(files, presetDepthFactor);
    const retainedJson = JSON.stringify(calculated);

    // Mutate caller inputs and current factor after capture.
    files[0] = { additions: 999, deletions: 888 };
    files.push({ additions: 50, deletions: 25 });
    presetDepthFactor = 12;

    const decoded = JSON.parse(retainedJson) as Record<string, unknown>;
    const replayed = readCompletedReviewUnitCalculationV1(decoded);

    // Mutate the decoded record after replay.
    decoded.additions = 1234;
    decoded.deletions = 5678;
    decoded.presetDepthFactor = 99;
    decoded.reviewUnits = 999999;

    expect(calculated).toEqual(expected);
    expect(replayed).toEqual(expected);
    expect(Object.isFrozen(replayed)).toBe(true);
    expect(presetDepthFactor).toBe(12);
  });

  describe('rejects single-field mutations of a retained calculation', () => {
    const base = readCompletedReviewUnitCalculationV1(
      roundTrip(
        calculateSnapshotReviewUnitsV1(
          [
            { additions: 6, deletions: 2 },
            { additions: 3, deletions: 4 },
          ],
          3,
        ),
      ),
    );

    it.each([
      { field: 'additions', value: base.additions + 1, error: RangeError },
      { field: 'additions', value: base.additions - 1, error: RangeError },
      { field: 'additions', value: -1, error: RangeError },
      { field: 'additions', value: -0, error: RangeError },
      { field: 'additions', value: 9.5, error: RangeError },
      { field: 'additions', value: '9', error: RangeError },
      { field: 'additions', value: undefined, error: RangeError },
      { field: 'deletions', value: base.deletions + 1, error: RangeError },
      { field: 'deletions', value: base.deletions - 1, error: RangeError },
      { field: 'deletions', value: -1, error: RangeError },
      { field: 'deletions', value: -0, error: RangeError },
      { field: 'deletions', value: 6.5, error: RangeError },
      { field: 'deletions', value: '6', error: RangeError },
      { field: 'deletions', value: undefined, error: RangeError },
      { field: 'presetDepthFactor', value: base.presetDepthFactor + 1, error: RangeError },
      { field: 'presetDepthFactor', value: base.presetDepthFactor - 1, error: RangeError },
      { field: 'presetDepthFactor', value: 0, error: RangeError },
      { field: 'presetDepthFactor', value: -3, error: RangeError },
      { field: 'presetDepthFactor', value: 2.5, error: RangeError },
      { field: 'presetDepthFactor', value: '3', error: RangeError },
      { field: 'presetDepthFactor', value: undefined, error: RangeError },
      { field: 'formulaVersion', value: 0, error: TypeError },
      { field: 'formulaVersion', value: 2, error: TypeError },
      { field: 'formulaVersion', value: '1', error: TypeError },
      { field: 'formulaVersion', value: null, error: TypeError },
      { field: 'formulaVersion', value: undefined, error: TypeError },
      { field: 'reviewUnits', value: base.reviewUnits + 1, error: RangeError },
      { field: 'reviewUnits', value: base.reviewUnits - 1, error: RangeError },
      { field: 'reviewUnits', value: -1, error: RangeError },
      { field: 'reviewUnits', value: -0, error: RangeError },
      { field: 'reviewUnits', value: 45.5, error: RangeError },
      { field: 'reviewUnits', value: '45', error: RangeError },
      { field: 'reviewUnits', value: Number.MAX_SAFE_INTEGER + 1, error: RangeError },
      { field: 'reviewUnits', value: undefined, error: RangeError },
    ])('rejects mutating $field to $value', ({ field, value, error }) => {
      const mutated: Record<string, unknown> = { ...base, [field]: value };
      expect(() => readCompletedReviewUnitCalculationV1(mutated)).toThrow(error);
    });
  });
});
