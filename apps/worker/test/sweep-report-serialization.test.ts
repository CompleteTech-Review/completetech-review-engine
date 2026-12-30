import { describe, expect, it, vi } from 'vitest';
import {
  createOpenPrSweep,
  type SweepHead,
  type SweepInstallation,
  type SweepResult,
} from '../src/open-pr-sweep.js';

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
  const installation = { tenantId: 'tenant-a', installationId: 'installation-a' };
  const head = { repositoryId: 'repo-a', pullNumber: 3, headSha: 'a'.repeat(40) };
  const enqueue = vi.fn(async (_i: SweepInstallation, _head: SweepHead) => 'admitted' as const);
  const sweep = createOpenPrSweep({
    async *installations() {
      yield installation;
    },
    async *openHeads() {
      yield head;
    },
    enqueue,
  });
  return { sweep, enqueue };
}

describe('scheduled sweep report serialization', () => {
  it('silently skips a tick while a manual sweep is running', async () => {
    vi.useFakeTimers();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const enqueueGate = deferred<'admitted'>();
      const enqueueStarted = deferred<void>();
      const installation = { tenantId: 'tenant-a', installationId: 'installation-a' };
      const head = { repositoryId: 'repo-a', pullNumber: 3, headSha: 'a'.repeat(40) };
      const enqueue = vi.fn(() => {
        enqueueStarted.resolve();
        return enqueueGate.promise;
      });
      const sweep = createOpenPrSweep({
        async *installations() {
          yield installation;
        },
        async *openHeads() {
          yield head;
        },
        enqueue,
      });
      const report = vi.fn();
      const onReportError = vi.fn();
      const stop = sweep.schedule(100, report, onReportError);
      const manualRun = sweep.run();

      await enqueueStarted.promise;
      expect(enqueue).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(100);
      expect(enqueue).toHaveBeenCalledOnce();
      expect(report).not.toHaveBeenCalled();
      expect(onReportError).not.toHaveBeenCalled();
      expect(consoleError).not.toHaveBeenCalled();

      stop();
      enqueueGate.resolve('admitted');
      await manualRun;
    } finally {
      consoleError.mockRestore();
      vi.useRealTimers();
    }
  });

  it('skips ticks until a successful report completes and honors stop while reporting', async () => {
    vi.useFakeTimers();
    try {
      const { sweep, enqueue } = makeSweep();
      const reportGate = deferred<void>();
      const report = vi.fn(() => reportGate.promise);
      const onReportError = vi.fn();
      const stop = sweep.schedule(100, report, onReportError);

      await vi.advanceTimersByTimeAsync(100);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(300);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledOnce();

      stop();
      reportGate.resolve();
      await vi.advanceTimersByTimeAsync(500);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledOnce();
      expect(onReportError).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps ticks out while a rejected report is waiting on its fallback, then recovers', async () => {
    vi.useFakeTimers();
    try {
      const { sweep, enqueue } = makeSweep();
      const alertGate = deferred<void>();
      const fallbackGate = deferred<void>();
      const reportError = new Error('alert delivery failed');
      const report = vi
        .fn()
        .mockImplementationOnce(async () => {
          await alertGate.promise;
          throw reportError;
        })
        .mockResolvedValue(undefined);
      const onReportError = vi.fn((_result: SweepResult, _error: unknown) => fallbackGate.promise);
      const stop = sweep.schedule(100, report, onReportError);

      await vi.advanceTimersByTimeAsync(100);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledOnce();
      expect(onReportError).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(300);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledOnce();
      expect(onReportError).not.toHaveBeenCalled();

      alertGate.reject(reportError);
      await vi.advanceTimersByTimeAsync(0);
      expect(onReportError).toHaveBeenCalledOnce();
      expect(onReportError.mock.calls[0]?.[1]).toBe(reportError);

      await vi.advanceTimersByTimeAsync(300);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledOnce();
      expect(onReportError).toHaveBeenCalledOnce();

      fallbackGate.resolve();
      await vi.advanceTimersByTimeAsync(100);
      expect(enqueue).toHaveBeenCalledTimes(2);
      expect(report).toHaveBeenCalledTimes(2);
      expect(onReportError).toHaveBeenCalledOnce();
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
