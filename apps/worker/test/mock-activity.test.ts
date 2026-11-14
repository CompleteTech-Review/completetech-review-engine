import { afterEach, describe, expect, it, vi } from 'vitest';
import { CancelledFailure } from '@temporalio/common';
import { createMockCompletionActivity } from '../src/mock-activity.js';
import type { PreparedReview, ReviewWorkflowResult } from '../src/types.js';

const prepared: PreparedReview = {
  reviewId: 'owned-review',
  headSha: 'a'.repeat(40),
  agentCount: 0,
};
const result: ReviewWorkflowResult = {
  reviewId: prepared.reviewId,
  headSha: prepared.headSha,
  status: 'incomplete',
  reason: 'owned-fixture',
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

afterEach(() => vi.useRealTimers());

describe('mock completion heartbeat adapter with a fake Temporal activity context', () => {
  it('heartbeats immediately and repeatedly, then clears its owned timer after resolution', async () => {
    vi.useFakeTimers();
    const pending = deferred<ReviewWorkflowResult>();
    const heartbeat = vi.fn();
    const controller = new AbortController();
    const execute = vi.fn(() => pending.promise);
    const activity = createMockCompletionActivity({ execute }, () => ({
      heartbeat,
      cancellationSignal: controller.signal,
    }));
    const execution = activity(prepared);
    expect(heartbeat).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(prepared, expect.any(AbortSignal));
    await vi.advanceTimersByTimeAsync(1000);
    expect(heartbeat).toHaveBeenCalledTimes(3);
    pending.resolve(result);
    expect(await execution).toBe(result);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(heartbeat).toHaveBeenCalledTimes(3);
  });

  it('propagates service-delivered cancellation through the merged signal', async () => {
    vi.useFakeTimers();
    const pending = deferred<ReviewWorkflowResult>();
    const controller = new AbortController();
    let received: AbortSignal | undefined;
    const execute = vi.fn((_prepared: PreparedReview, signal?: AbortSignal) => {
      received = signal;
      return pending.promise;
    });
    const execution = createMockCompletionActivity({ execute }, () => ({
      heartbeat: vi.fn(),
      cancellationSignal: controller.signal,
    }))(prepared);
    expect(received?.aborted).toBe(false);
    const cancelled = expect(execution).rejects.toBeInstanceOf(CancelledFailure);
    controller.abort();
    expect(received?.aborted).toBe(true);
    pending.resolve(result);
    await cancelled;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for executor cleanup before reporting service cancellation instead of a retryable DB error', async () => {
    vi.useFakeTimers();
    const pending = deferred<ReviewWorkflowResult>();
    const controller = new AbortController();
    let settled = false;
    const activity = createMockCompletionActivity({ execute: () => pending.promise }, () => ({
      heartbeat: vi.fn(),
      cancellationSignal: controller.signal,
    }));
    const execution = activity(prepared).finally(() => {
      settled = true;
    });
    const cancelled = expect(execution).rejects.toMatchObject({
      name: 'CancelledFailure',
      message: 'Mock review activity cancelled',
    });
    controller.abort();
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.reject(new Error('owned DB failure with secret-canary'));
    await cancelled;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts execution when a subsequent heartbeat fails and cleans up after rejection', async () => {
    vi.useFakeTimers();
    const pending = deferred<ReviewWorkflowResult>();
    const controller = new AbortController();
    const heartbeat = vi
      .fn()
      .mockImplementationOnce(() => undefined)
      .mockImplementation(() => {
        throw new Error('owned heartbeat unavailable');
      });
    let received: AbortSignal | undefined;
    const execute = vi.fn((_prepared: PreparedReview, signal?: AbortSignal) => {
      received = signal;
      return pending.promise;
    });
    const execution = createMockCompletionActivity({ execute }, () => ({
      heartbeat,
      cancellationSignal: controller.signal,
    }))(prepared);
    const rejected = expect(execution).rejects.toThrow('owned execution stopped');
    await vi.advanceTimersByTimeAsync(500);
    expect(received?.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
    pending.reject(new Error('owned execution stopped'));
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not invoke the executor or retain timers when the initial heartbeat throws', async () => {
    vi.useFakeTimers();
    const execute = vi.fn();
    const activity = createMockCompletionActivity({ execute }, () => ({
      heartbeat: () => {
        throw new Error('owned initial heartbeat failure');
      },
      cancellationSignal: new AbortController().signal,
    }));
    await expect(activity(prepared)).rejects.toThrow('owned initial heartbeat failure');
    expect(execute).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears timers when execution fails before any service cancellation arrives', async () => {
    vi.useFakeTimers();
    const execute = vi.fn().mockRejectedValue(new Error('owned persistence failure'));
    const activity = createMockCompletionActivity({ execute }, () => ({
      heartbeat: vi.fn(),
      cancellationSignal: new AbortController().signal,
    }));
    await expect(activity(prepared)).rejects.toThrow('owned persistence failure');
    expect(vi.getTimerCount()).toBe(0);
  });
});
