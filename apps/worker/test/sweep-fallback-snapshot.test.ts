import { describe, expect, it, vi } from 'vitest';
import { createOpenPrSweep, type SweepResult } from '../src/open-pr-sweep.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('scheduled sweep fallback snapshots', () => {
  it('preserves counts through throws, mutations, held fallback, recovery, and manual runs', async () => {
    vi.useFakeTimers();
    try {
      let inventoryRun = 0;
      const enqueue = vi.fn(async (_installation, head: { pullNumber: number }) =>
        head.pullNumber === 2 ? ('reused' as const) : ('admitted' as const),
      );
      const sweep = createOpenPrSweep({
        async *installations() {
          yield { tenantId: 'tenant-a', installationId: 'installation-a' };
        },
        async *openHeads() {
          inventoryRun++;
          yield { repositoryId: 'repo-a', pullNumber: 1, headSha: 'a'.repeat(40) };
          if (inventoryRun === 1) {
            yield { repositoryId: 'repo-a', pullNumber: 2, headSha: 'b'.repeat(40) };
            throw new Error('inventory incomplete');
          }
        },
        enqueue,
      });

      const delayedReport = deferred<void>();
      const heldFallback = deferred<void>();
      const syncError = new Error('synchronous reporter failure');
      const delayedError = new Error('delayed reporter failure');
      const report = vi
        .fn<(result: SweepResult) => void | Promise<void>>()
        .mockImplementationOnce((result) => {
          Object.assign(result, { admitted: 0, reused: 0, failed: 0 });
          throw syncError;
        })
        .mockImplementationOnce(async (result) => {
          Object.assign(result, { admitted: 0, reused: 0, failed: 0 });
          await delayedReport.promise;
          throw delayedError;
        })
        .mockResolvedValue(undefined);
      const fallbacks: Array<{ result: SweepResult; error: unknown }> = [];
      const onReportError = vi.fn((result: SweepResult, error: unknown) => {
        fallbacks.push({ result, error });
        return fallbacks.length === 2 ? heldFallback.promise : undefined;
      });
      const stop = sweep.schedule(100, report, onReportError);

      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenCalledTimes(1);
      expect(onReportError).toHaveBeenCalledOnce();
      expect(fallbacks[0]).toEqual({
        result: { admitted: 1, reused: 1, failed: 1 },
        error: syncError,
      });
      expect(fallbacks[0]?.result).not.toBe(report.mock.calls[0]?.[0]);

      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenCalledTimes(2);
      expect(enqueue).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(300);
      expect(report).toHaveBeenCalledTimes(2);
      expect(enqueue).toHaveBeenCalledTimes(3);

      delayedReport.reject(delayedError);
      await vi.advanceTimersByTimeAsync(0);
      expect(onReportError).toHaveBeenCalledTimes(2);
      expect(fallbacks[1]).toEqual({
        result: { admitted: 1, reused: 0, failed: 0 },
        error: delayedError,
      });
      expect(fallbacks[1]?.result).not.toBe(report.mock.calls[1]?.[0]);

      await vi.advanceTimersByTimeAsync(300);
      expect(report).toHaveBeenCalledTimes(2);
      expect(onReportError).toHaveBeenCalledTimes(2);
      expect(enqueue).toHaveBeenCalledTimes(3);

      heldFallback.resolve();
      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenCalledTimes(3);
      expect(onReportError).toHaveBeenCalledTimes(2);
      expect(enqueue).toHaveBeenCalledTimes(4);

      await expect(sweep.run()).resolves.toEqual({ admitted: 1, reused: 0, failed: 0 });
      expect(enqueue).toHaveBeenCalledTimes(5);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
