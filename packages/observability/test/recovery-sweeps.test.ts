import { describe, expect, it } from 'vitest';
import { summarizeRecoverySweep, type RecoverySweep } from '../src/index.js';

const positive: RecoverySweep = {
  evidence: 'complete',
  outcomes: ['admitted', 'reused', 'unresolved', 'snapshot-mismatch'],
};
const empty: RecoverySweep = {
  evidence: 'complete',
  outcomes: ['reused', 'unresolved', 'snapshot-mismatch'],
};

describe('passive recovery sweep summary', () => {
  it('counts only new admissions and requires two explicitly consecutive positive sweeps', () => {
    const first = summarizeRecoverySweep(null, positive, false);
    expect(first).toEqual({
      evidence: 'complete',
      missedPullRequests: 1,
      twoPositiveEligible: false,
    });
    expect(summarizeRecoverySweep(first, positive, true)).toEqual({
      evidence: 'complete',
      missedPullRequests: 1,
      twoPositiveEligible: true,
    });
    expect(summarizeRecoverySweep(first, positive, false).twoPositiveEligible).toBe(false);
    expect(summarizeRecoverySweep(first, empty, true).twoPositiveEligible).toBe(false);
    expect(
      summarizeRecoverySweep(summarizeRecoverySweep(first, empty, true), positive, true)
        .twoPositiveEligible,
    ).toBe(false);
  });
  it.each(['incomplete', 'unavailable'] as const)(
    '%s evidence stays unknown and breaks the pair',
    (evidence) => {
      const first = summarizeRecoverySweep(null, positive, false);
      const gap = summarizeRecoverySweep(first, { evidence }, true);
      expect(gap).toEqual({ evidence, missedPullRequests: null, twoPositiveEligible: null });
      expect(summarizeRecoverySweep(gap, positive, true).twoPositiveEligible).toBe(false);
    },
  );
  it('rejects malformed evidence rather than treating it as a zero', () => {
    expect(() =>
      summarizeRecoverySweep(null, { evidence: 'complete' } as RecoverySweep, false),
    ).toThrow();
    expect(() =>
      summarizeRecoverySweep(
        null,
        { evidence: 'complete', outcomes: ['other'] } as unknown as RecoverySweep,
        false,
      ),
    ).toThrow();
    expect(() => summarizeRecoverySweep(null, positive, undefined as unknown as boolean)).toThrow();
  });
});
