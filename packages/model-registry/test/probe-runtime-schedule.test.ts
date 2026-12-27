import { describe, expect, it, vi } from 'vitest';
import { createRuntimeProbeSchedule } from '../src/index.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const reference = { modelId: '22222222-2222-2222-2222-222222222222', modelVersion: 1 };

describe('runtime probe schedule', () => {
  it('waits for cleanup after failure before starting another cycle and stopping', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const completion = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const probeWithCompletion = vi.fn(
      (_tenant: string, _reference: typeof reference, _signal: AbortSignal) => ({
        result: Promise.reject(new Error('denied')),
        completion,
      }),
    );
    const schedule = createRuntimeProbeSchedule({
      targets: [{ tenantId, reference }],
      intervalMs: 10,
      runtime: { probeWithCompletion },
    });
    try {
      schedule.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(probeWithCompletion).toHaveBeenCalledTimes(1);
      const signal = probeWithCompletion.mock.calls[0]![2];
      let stopped = false;
      const stop = schedule.stop().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      expect(signal.aborted).toBe(true);
      expect(stopped).toBe(false);
      finish();
      await stop;
      await vi.advanceTimersByTimeAsync(100);
      expect(probeWithCompletion).toHaveBeenCalledTimes(1);
    } finally {
      finish();
      await schedule.stop();
      vi.useRealTimers();
    }
  });
});
