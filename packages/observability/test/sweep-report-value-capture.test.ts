import { describe, expect, it, vi } from 'vitest';
import { createSweepReporter, type SweepReport } from '../src/sweep-reporter.js';

const result = (admitted: number, failed = 0): SweepReport => ({ admitted, reused: 1, failed });

describe('sweep report value capture', () => {
  it('reads each count once and uses the captured admitted value for summaries and alerts', async () => {
    const record = vi.fn();
    const alert = vi.fn();
    const report = createSweepReporter({ recordRecoverySweep: record }, alert);
    const changing: SweepReport & {
      admittedReads: number;
      reusedReads: number;
      failedReads: number;
    } = {
      get admitted() {
        return this.admittedReads++ === 0 ? 2 : 20;
      },
      admittedReads: 0,
      get reused() {
        return this.reusedReads++ === 0 ? 1 : -1;
      },
      reusedReads: 0,
      get failed() {
        return this.failedReads++ === 0 ? 0 : 1;
      },
      failedReads: 0,
    };

    await report(result(1));
    await report(changing);

    expect(changing.admittedReads).toBe(1);
    expect(changing.reusedReads).toBe(1);
    expect(changing.failedReads).toBe(1);
    expect(record.mock.calls.map(([summary]) => summary)).toEqual([
      { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
      { evidence: 'complete', missedPullRequests: 2, twoPositiveEligible: true },
    ]);
    expect(alert).toHaveBeenCalledExactlyOnceWith({ missedPullRequests: 2 });
  });

  it('breaks the streak when a count getter throws, then reports later counts independently', async () => {
    const record = vi.fn();
    const alert = vi.fn();
    const report = createSweepReporter({ recordRecoverySweep: record }, alert);
    await report(result(2));
    const broken = {
      admitted: 7,
      reused: 1,
      get failed(): number {
        throw new Error('count unavailable');
      },
    } as SweepReport;

    expect(() => report(broken)).toThrow('count unavailable');
    await report(result(3));

    expect(record).toHaveBeenCalledTimes(2);
    expect(record.mock.calls.map(([summary]) => summary.missedPullRequests)).toEqual([2, 3]);
    expect(alert).not.toHaveBeenCalled();
  });

  it('resets zero and incomplete histories independently for each reporter', async () => {
    const alertsA = vi.fn();
    const alertsB = vi.fn();
    const reportA = createSweepReporter({ recordRecoverySweep: vi.fn() }, alertsA);
    const reportB = createSweepReporter({ recordRecoverySweep: vi.fn() }, alertsB);

    await reportA(result(2));
    await reportB(result(4));
    await reportA(result(0));
    await reportB(result(1, 1));
    await reportA(result(3));
    await reportB(result(5));

    expect(alertsA).not.toHaveBeenCalled();
    expect(alertsB).not.toHaveBeenCalled();
    await reportA(result(1));
    await reportB(result(1));
    expect(alertsA).toHaveBeenCalledExactlyOnceWith({ missedPullRequests: 1 });
    expect(alertsB).toHaveBeenCalledExactlyOnceWith({ missedPullRequests: 1 });
  });
});
