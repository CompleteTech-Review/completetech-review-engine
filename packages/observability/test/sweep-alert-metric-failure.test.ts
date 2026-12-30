import { describe, expect, it, vi } from 'vitest';
import { createSweepReporter } from '../src/sweep-reporter.js';

const result = (admitted: number, failed = 0) => ({ admitted, reused: 1, failed });

describe('sweep alert and metric failures', () => {
  it('attempts an eligible alert when recording throws and preserves both failures', async () => {
    const metricError = new Error('metric failed');
    const alertError = new Error('alert failed');
    const record = vi
      .fn()
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw metricError;
      });
    const alert = vi.fn().mockRejectedValueOnce(alertError);
    const report = createSweepReporter({ recordRecoverySweep: record }, alert);

    await report(result(2));
    await expect(report(result(3))).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [metricError, alertError],
    });
    await expect(report(result(4))).resolves.toBeUndefined();

    expect(record).toHaveBeenCalledTimes(3);
    expect(alert).toHaveBeenCalledTimes(2);
    expect(alert).toHaveBeenCalledWith({ missedPullRequests: 3 });
    expect(alert).toHaveBeenNthCalledWith(2, { missedPullRequests: 4 });
  });

  it('uses captured eligibility and count when the recorder mutates its summary', async () => {
    const record = vi.fn((summary) => {
      Object.assign(summary, {
        evidence: 'incomplete',
        missedPullRequests: null,
        twoPositiveEligible: null,
      });
    });
    const alert = vi.fn();
    const report = createSweepReporter({ recordRecoverySweep: record }, alert);

    await report(result(2));
    await report(result(4));

    expect(alert).toHaveBeenCalledOnce();
    expect(alert).toHaveBeenCalledWith({ missedPullRequests: 4 });
  });

  it('updates continuity once despite async alert rejection and breaks it on incomplete input', async () => {
    const alertError = new Error('delivery failed');
    const alert = vi.fn().mockRejectedValueOnce(alertError).mockResolvedValue(undefined);
    const record = vi.fn();
    const report = createSweepReporter({ recordRecoverySweep: record }, alert);

    await report(result(1));
    await expect(report(result(2))).rejects.toBe(alertError);
    await expect(report(result(3))).resolves.toBeUndefined();
    await report(result(1, 1));
    await report(result(1));

    expect(record).toHaveBeenCalledTimes(5);
    expect(alert).toHaveBeenCalledTimes(2);
    expect(alert).toHaveBeenNthCalledWith(1, { missedPullRequests: 2 });
  });

  it('rejects invalid input synchronously without calling either output', () => {
    const record = vi.fn();
    const alert = vi.fn();
    const report = createSweepReporter({ recordRecoverySweep: record }, alert);

    expect(() => report(result(-1))).toThrow(TypeError);
    expect(record).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });
});
