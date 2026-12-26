import { describe, expect, it, vi } from 'vitest';
import { createSweepReporter } from '../src/sweep-reporter.js';

const result = (admitted: number, failed = 0) => ({ admitted, reused: 1, failed });

describe('sweep reporter', () => {
  it('records each complete count and alerts on consecutive positive sweeps', async () => {
    const record = vi.fn();
    const alert = vi.fn();
    const report = createSweepReporter({ recordRecoverySweep: record }, alert);
    await report(result(2));
    await report(result(1));
    await report(result(0));
    await report(result(3));
    expect(record.mock.calls.map(([summary]) => summary.missedPullRequests)).toEqual([2, 1, 0, 3]);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith({ missedPullRequests: 1 });
  });

  it('breaks continuity on incomplete sweeps and rejects invalid results', async () => {
    const record = vi.fn();
    const alert = vi.fn();
    const report = createSweepReporter({ recordRecoverySweep: record }, alert);
    await report(result(1));
    await report(result(3, 1));
    await report(result(1));
    expect(alert).not.toHaveBeenCalled();
    expect(record.mock.calls[1]?.[0].evidence).toBe('incomplete');
    expect(() => report(result(-1))).toThrow();
    await report(result(1));
    expect(alert).not.toHaveBeenCalled();
  });

  it('updates continuity before async alert delivery and propagates failure', async () => {
    const alert = vi
      .fn()
      .mockRejectedValueOnce(new Error('delivery failed'))
      .mockResolvedValue(undefined);
    const report = createSweepReporter({ recordRecoverySweep: vi.fn() }, alert);
    await report(result(1));
    const failed = report(result(1));
    const next = report(result(1));
    await expect(failed).rejects.toThrow('delivery failed');
    await expect(next).resolves.toBeUndefined();
    expect(alert).toHaveBeenCalledTimes(2);
  });
});
