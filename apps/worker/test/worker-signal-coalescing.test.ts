import { EventEmitter } from 'node:events';
import type { RuntimeTelemetry } from '@ctr/observability';
import { describe, expect, it, vi } from 'vitest';
import {
  createWorkerShutdownHandler,
  runWithWorkerRuntimeTelemetry,
} from '../src/runtime-telemetry.js';

describe('worker signal shutdown coalescing', () => {
  it.each([
    ['SIGINT', 'SIGTERM'],
    ['SIGTERM', 'SIGINT'],
  ] as const)('hands off once for %s followed by %s while state lags', async (first, second) => {
    const signals = new EventEmitter();
    const events: string[] = [];
    let state = 'RUNNING';
    let settleWorker!: () => void;
    const workerSettled = new Promise<void>((resolve) => {
      settleWorker = resolve;
    });
    const shutdownWorker = vi.fn(() => {
      events.push('worker.shutdown');
    });
    const handler = createWorkerShutdownHandler({
      getState: () => state,
      shutdown: shutdownWorker,
    });
    const shutdownTelemetry = vi.fn(async () => {
      events.push('telemetry.shutdown');
      return false;
    });
    const telemetry = { enabled: true } as RuntimeTelemetry;

    const lifecycle = runWithWorkerRuntimeTelemetry({
      signals: signals as unknown as Pick<NodeJS.Process, 'once' | 'removeListener'>,
      startTelemetry: async () => telemetry,
      shutdownTelemetry,
      run: async ({ onShutdown }) => {
        onShutdown(handler.handler);
        signals.emit(first);
        signals.emit(second);
        expect(shutdownWorker).toHaveBeenCalledTimes(1);
        expect(shutdownTelemetry).not.toHaveBeenCalled();
        await workerSettled;
      },
    });

    await Promise.resolve();
    expect(shutdownWorker).toHaveBeenCalledTimes(1);
    expect(shutdownTelemetry).not.toHaveBeenCalled();
    state = 'STOPPED';
    events.push('worker.settled');
    settleWorker();
    await lifecycle;

    expect(handler.wasRequested()).toBe(true);
    expect(shutdownWorker).toHaveBeenCalledTimes(1);
    expect(shutdownTelemetry).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['worker.shutdown', 'worker.settled', 'telemetry.shutdown']);
    expect(signals.listenerCount('SIGINT')).toBe(0);
    expect(signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('preserves the worker error when telemetry shutdown reports failure', async () => {
    const signals = new EventEmitter();
    const workerError = new Error('worker execution failed');
    const shutdownTelemetry = vi.fn(async () => false);

    await expect(
      runWithWorkerRuntimeTelemetry({
        signals: signals as unknown as Pick<NodeJS.Process, 'once' | 'removeListener'>,
        startTelemetry: async () => ({ enabled: true }) as RuntimeTelemetry,
        shutdownTelemetry,
        run: async () => {
          throw workerError;
        },
      }),
    ).rejects.toBe(workerError);

    expect(shutdownTelemetry).toHaveBeenCalledTimes(1);
    expect(signals.listenerCount('SIGINT')).toBe(0);
    expect(signals.listenerCount('SIGTERM')).toBe(0);
  });
});
