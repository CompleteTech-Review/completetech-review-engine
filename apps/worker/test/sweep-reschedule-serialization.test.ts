import { describe, expect, it, vi } from 'vitest';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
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

function makeSweep() {
  let sweepNumber = 0;
  const sweep = createOpenPrSweep({
    async *installations() {
      yield { tenantId: 'tenant-a', installationId: 'installation-a' };
    },
    async *openHeads() {
      sweepNumber++;
      if (sweepNumber <= 3) {
        yield { repositoryId: 'repo-a', pullNumber: sweepNumber, headSha: 'a'.repeat(40) };
      }
    },
    async enqueue() {
      return 'admitted' as const;
    },
  });
  return sweep;
}

describe('open PR sweep schedule replacement serialization', () => {
  it('shares the scheduled guard across stopped, replacement, and overlapping registrations', async () => {
    vi.useFakeTimers();
    try {
      const sweep = makeSweep();
      const firstReportGate = deferred<void>();
      const firstReportStarted = deferred<void>();
      const firstReport = vi.fn(() => {
        firstReportStarted.resolve();
        return firstReportGate.promise;
      });
      const replacementReport = vi.fn();
      const concurrentReport = vi.fn();

      const stopFirst = sweep.schedule(100, firstReport, vi.fn());
      await vi.advanceTimersByTimeAsync(100);
      await firstReportStarted.promise;
      stopFirst();

      const stopReplacement = sweep.schedule(100, replacementReport, vi.fn());
      const stopConcurrent = sweep.schedule(150, concurrentReport, vi.fn());
      await vi.advanceTimersByTimeAsync(300);
      expect(firstReport).toHaveBeenCalledOnce();
      expect(replacementReport).not.toHaveBeenCalled();
      expect(concurrentReport).not.toHaveBeenCalled();

      firstReportGate.resolve();
      await vi.advanceTimersByTimeAsync(100);
      expect(replacementReport).toHaveBeenCalledOnce();
      expect(concurrentReport).not.toHaveBeenCalled();
      stopReplacement();
      stopConcurrent();
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases the shared guard after a rejecting fallback and keeps coordinators independent', async () => {
    vi.useFakeTimers();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const sweep = makeSweep();
      const otherSweep = makeSweep();
      const fallbackGate = deferred<void>();
      const reportError = new Error('report failed');
      const report = vi.fn().mockRejectedValueOnce(reportError).mockResolvedValue(undefined);
      const fallback = vi.fn(() => fallbackGate.promise);
      const stop = sweep.schedule(100, report, fallback);
      const otherReport = vi.fn();
      const stopOther = otherSweep.schedule(100, otherReport, vi.fn());

      await vi.advanceTimersByTimeAsync(100);
      expect(fallback).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(0);
      expect(otherReport).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(200);
      expect(report).toHaveBeenCalledOnce();

      fallbackGate.reject(new Error('fallback failed'));
      await vi.advanceTimersByTimeAsync(0);
      expect(consoleError).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenCalledTimes(2);
      stop();
      stopOther();
    } finally {
      consoleError.mockRestore();
      vi.useRealTimers();
    }
  });

  it('passes serialized consecutive results through the reporter in order', async () => {
    vi.useFakeTimers();
    try {
      const sweep = makeSweep();
      const samples: number[] = [];
      const measurements = {
        recordRecoverySweep(summary: RecoverySweepSummary) {
          if (summary.evidence === 'complete') samples.push(summary.missedPullRequests!);
        },
      };
      const alert = vi.fn(async (_event: { readonly missedPullRequests: number }) => undefined);
      const report = createSweepReporter(measurements, alert);
      const reportGate = deferred<void>();
      const reportStarted = deferred<void>();
      let reportCalls = 0;
      const heldReport = vi.fn(async (result: SweepResult) => {
        reportCalls++;
        await report(result);
        if (reportCalls === 1) {
          reportStarted.resolve();
          await reportGate.promise;
        }
      });
      const stop = sweep.schedule(100, heldReport, vi.fn());

      await vi.advanceTimersByTimeAsync(100);
      await reportStarted.promise;
      await vi.advanceTimersByTimeAsync(200);
      expect(samples).toEqual([1]);
      expect(alert).not.toHaveBeenCalled();

      reportGate.resolve();
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(100);
      expect(samples).toEqual([1, 1, 1]);
      expect(alert).toHaveBeenCalledTimes(2);
      expect(alert).toHaveBeenNthCalledWith(1, { missedPullRequests: 1 });
      expect(alert).toHaveBeenNthCalledWith(2, { missedPullRequests: 1 });
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
