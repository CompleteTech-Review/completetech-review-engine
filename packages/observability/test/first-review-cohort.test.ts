import { describe, expect, it } from 'vitest';
import { summarizeFirstReviewCohort } from '../src/index.js';

const window = { startMs: 100, endMs: 200, asOfMs: 300, deadlineMs: 100 };

describe('first-review cohort', () => {
  it('uses earliest observed receipt once, reports unfinished and late, and excludes outside admissions', () => {
    expect(
      summarizeFirstReviewCohort(
        [
          { id: 'a', admittedAtMs: 100, receiptTimesMs: [250, 150, 150], failedAtMs: null },
          { id: 'b', admittedAtMs: 110, receiptTimesMs: [230], failedAtMs: null },
          { id: 'c', admittedAtMs: 150, receiptTimesMs: [301], failedAtMs: null },
          { id: 'd', admittedAtMs: 199, receiptTimesMs: [], failedAtMs: 250 },
          { id: 'outside', admittedAtMs: 200, receiptTimesMs: [], failedAtMs: null },
        ],
        window,
      ),
    ).toEqual({ size: 4, completed: 2, pending: 1, failed: 1, late: 3, p50Ms: 50, p95Ms: 120 });
  });
  it('returns unknown percentiles for an empty cohort and treats the deadline as inclusive', () => {
    expect(summarizeFirstReviewCohort([], window)).toEqual({
      size: 0,
      completed: 0,
      pending: 0,
      failed: 0,
      late: 0,
      p50Ms: null,
      p95Ms: null,
    });
    expect(
      summarizeFirstReviewCohort(
        [{ id: 'a', admittedAtMs: 100, receiptTimesMs: [200], failedAtMs: null }],
        window,
      ).late,
    ).toBe(0);
  });
  it('applies failures at the cutoff and gives an observed receipt precedence', () => {
    const base = { id: 'a', admittedAtMs: 100, receiptTimesMs: [], failedAtMs: 301 };
    expect(summarizeFirstReviewCohort([base], window).pending).toBe(1);
    expect(summarizeFirstReviewCohort([{ ...base, failedAtMs: 300 }], window).failed).toBe(1);
    expect(
      summarizeFirstReviewCohort([{ ...base, failedAtMs: 200, receiptTimesMs: [250] }], window)
        .completed,
    ).toBe(1);
  });
  it('rejects duplicate units, impossible receipts, and invalid windows', () => {
    const unit = { id: 'a', admittedAtMs: 100, receiptTimesMs: [], failedAtMs: null };
    expect(() => summarizeFirstReviewCohort([unit, unit], window)).toThrow();
    expect(() => summarizeFirstReviewCohort([{ ...unit, receiptTimesMs: [99] }], window)).toThrow();
    expect(() => summarizeFirstReviewCohort([], { ...window, asOfMs: 199 })).toThrow();
  });
});
