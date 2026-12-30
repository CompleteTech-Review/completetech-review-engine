import { describe, expect, it } from 'vitest';
import { readCompletedReviewUnitCalculationV1 } from '../src/completed-formula-replay.js';

const max = Number.MAX_SAFE_INTEGER;
const completed = {
  formulaVersion: 1,
  additions: 5,
  deletions: 2,
  presetDepthFactor: 3,
  reviewUnits: 21,
};

function roundTrip(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

describe('completed review-unit formula replay v1', () => {
  it.each([
    { formulaVersion: 1, additions: 0, deletions: 0, presetDepthFactor: 3, reviewUnits: 0 },
    completed,
    {
      formulaVersion: 1,
      additions: max - 1,
      deletions: 1,
      presetDepthFactor: 1,
      reviewUnits: max,
    },
  ])('accepts a consistent JSON round trip: %o', (record) => {
    const replayed = readCompletedReviewUnitCalculationV1(roundTrip(record));
    expect(replayed).toEqual(record);
    expect(Object.isFrozen(replayed)).toBe(true);
    expect(replayed).not.toBe(record);
  });

  it('keeps the retained factor when current preset factors change', () => {
    const historical = roundTrip(completed);
    const currentPresetFactor = 9;
    expect(currentPresetFactor).not.toBe(completed.presetDepthFactor);

    expect(readCompletedReviewUnitCalculationV1(historical)).toEqual(completed);
  });

  it('returns a detached frozen calculation', () => {
    const record = { ...completed };
    const replayed = readCompletedReviewUnitCalculationV1(record);
    record.additions = 99;
    record.reviewUnits = 297;

    expect(replayed).toEqual(completed);
    expect(Object.isFrozen(replayed)).toBe(true);
  });

  it('captures each retained field once', () => {
    const reads = new Map<string, number>();
    const record: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(completed)) {
      Object.defineProperty(record, field, {
        get: () => {
          reads.set(field, (reads.get(field) ?? 0) + 1);
          return value;
        },
      });
    }

    expect(readCompletedReviewUnitCalculationV1(record)).toEqual(completed);
    expect([...reads.values()]).toEqual([1, 1, 1, 1, 1]);
  });

  it.each([
    null,
    [],
    { ...completed, formulaVersion: 2 },
    { ...completed, formulaVersion: '1' },
    { ...completed, additions: undefined },
    { ...completed, deletions: undefined },
    { ...completed, presetDepthFactor: undefined },
    { ...completed, reviewUnits: undefined },
    { ...completed, formulaVersion: undefined },
    { ...completed, reviewUnits: 20 },
    { ...completed, additions: max, deletions: 1, reviewUnits: max },
    { ...completed, additions: -0 },
  ])('rejects an invalid or inconsistent retained record: %o', (record) => {
    expect(() => readCompletedReviewUnitCalculationV1(record)).toThrow();
  });
});
