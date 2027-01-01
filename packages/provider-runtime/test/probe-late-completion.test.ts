import {
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderStreamEvent,
} from '@ctr/core';
import { afterEach, describe, expect, it } from 'vitest';
import { probeProviderCapabilitiesWithCompletion } from '../src/probe.js';

const MODEL = 'synthetic-probe-model';
const USAGE = { inputTokens: 2, outputTokens: 3 };
const TEXT_EVENT: ProviderStreamEvent = { type: 'text_delta', text: 'ok' };
const COMPLETED_EVENT: ProviderStreamEvent = {
  type: 'completed',
  finishReason: 'stop',
  usage: USAGE,
};

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
  readonly reject: (reason?: unknown) => void;
  readonly isSettled: () => boolean;
}

interface SettlementState {
  settled: boolean;
  outcome?: 'fulfilled' | 'rejected';
  reason?: unknown;
}

interface FakeAdapterControls {
  onStructuredInvoke?: <T>(
    request: ProviderRequest<T>,
    options: ProviderCallOptions | undefined,
  ) => Promise<ProviderResponse<T>>;
  onStream?: (
    request: ProviderRequest,
    options: ProviderCallOptions | undefined,
  ) => AsyncIterable<ProviderStreamEvent>;
}

const pendingReleases: Array<() => void> = [];

function createDeferred<T>(fallbackValue?: T): Deferred<T> {
  let settled = false;
  let resolvePromise!: (value: T | PromiseLike<T>) => void;
  let rejectPromise!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    rejectPromise = (reason) => {
      if (settled) return;
      settled = true;
      reject(reason);
    };
  });
  pendingReleases.push(() => {
    if (!settled) resolvePromise(fallbackValue as T);
  });
  return {
    promise,
    resolve: resolvePromise,
    reject: rejectPromise,
    isSettled: () => settled,
  };
}

function trackSettlement(promise: Promise<unknown>): SettlementState {
  const state: SettlementState = { settled: false };
  void promise.then(
    () => {
      state.settled = true;
      state.outcome = 'fulfilled';
    },
    (reason: unknown) => {
      state.settled = true;
      state.outcome = 'rejected';
      state.reason = reason;
    },
  );
  return state;
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

async function flushEventLoop(): Promise<void> {
  await flushMicrotasks();
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
  await flushMicrotasks();
}

async function withUnhandledRejectionCapture<T>(
  run: (unhandled: unknown[]) => Promise<T>,
): Promise<T> {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    return await run(unhandled);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
}

function structuredResponse<T>(model: string): ProviderResponse<T> {
  return {
    provider: 'mock',
    model,
    text: '{"verdict":"ok"}',
    output: { verdict: 'ok' } as T,
    finishReason: 'stop',
    usage: USAGE,
  };
}

function createFakeAdapter(controls: FakeAdapterControls = {}): ProviderAdapter {
  return {
    provider: 'mock',
    capabilities: { streaming: true, structuredOutput: true },
    async invoke<T>(request: ProviderRequest<T>, options?: ProviderCallOptions) {
      if (request.structuredOutput?.name === '') {
        throw new ProviderError({ provider: 'mock', kind: 'invalid_request' });
      }
      if (options?.signal?.aborted) {
        throw new ProviderError({ provider: 'mock', kind: 'cancelled' });
      }
      if (request.structuredOutput?.name === 'ctr_capability_probe') {
        if (controls.onStructuredInvoke) {
          return controls.onStructuredInvoke(request, options);
        }
        return structuredResponse<T>(request.model);
      }
      return {
        provider: 'mock',
        model: request.model,
        text: 'ok',
        output: undefined,
        finishReason: 'stop',
        usage: USAGE,
      };
    },
    stream(request, options) {
      if (controls.onStream) return controls.onStream(request, options);
      return {
        [Symbol.asyncIterator]() {
          const events = [TEXT_EVENT, COMPLETED_EVENT];
          let index = 0;
          return {
            async next() {
              if (index < events.length) {
                const value = events[index]!;
                index += 1;
                return { done: false, value };
              }
              return { done: true, value: undefined };
            },
            async return() {
              return { done: true, value: undefined };
            },
          };
        },
      };
    },
  };
}

describe('probeProviderCapabilitiesWithCompletion late cleanup', () => {
  afterEach(() => {
    while (pendingReleases.length > 0) {
      const release = pendingReleases.pop();
      release?.();
    }
  });

  it('waits for late cleanup registered by a delayed invocation before settling', async () => {
    const invokeStarted = createDeferred<void>();
    const invokeGate = createDeferred<ProviderResponse<{ verdict: 'ok' }>>();
    const lateCleanup = createDeferred<void>();
    let capturedTrack: ProviderCallOptions['trackCompletion'];
    let streamCalled = false;

    const adapter = createFakeAdapter({
      onStructuredInvoke: async (_request, options) => {
        capturedTrack = options?.trackCompletion;
        invokeStarted.resolve();
        return (await invokeGate.promise) as ProviderResponse<never>;
      },
      onStream: () => {
        streamCalled = true;
        throw new Error('stream should not start after cancellation');
      },
    });

    const controller = new AbortController();
    const probe = probeProviderCapabilitiesWithCompletion(adapter, MODEL, controller.signal);
    const completionState = trackSettlement(probe.completion);

    await invokeStarted.promise;
    expect(typeof capturedTrack).toBe('function');

    controller.abort();
    await expect(probe.result).rejects.toMatchObject({ kind: 'cancelled' });

    await flushMicrotasks();
    expect(completionState.settled).toBe(false);

    // Register more cleanup work after cancellation has already settled result,
    // before the delayed invocation itself settles.
    capturedTrack?.(lateCleanup.promise);
    invokeGate.resolve(structuredResponse(MODEL));

    await flushMicrotasks();
    expect(streamCalled).toBe(false);
    expect(completionState.settled).toBe(false);

    lateCleanup.resolve();
    await probe.completion;
    expect(completionState.outcome).toBe('fulfilled');
  });

  it('waits for a pending stream read and delayed iterator closure after cancellation', async () => {
    const nextStarted = createDeferred<void>();
    const nextGate = createDeferred<IteratorResult<ProviderStreamEvent>>({
      done: true,
      value: undefined,
    });
    const returnStarted = createDeferred<void>();
    const returnGate = createDeferred<IteratorResult<ProviderStreamEvent>>({
      done: true,
      value: undefined,
    });
    const returnCleanup = createDeferred<void>();
    let capturedTrack: ProviderCallOptions['trackCompletion'];

    const adapter = createFakeAdapter({
      onStream: (_request, options) => {
        capturedTrack = options?.trackCompletion;
        return {
          [Symbol.asyncIterator]() {
            return {
              next() {
                nextStarted.resolve();
                return nextGate.promise;
              },
              return() {
                returnStarted.resolve();
                return returnGate.promise;
              },
            };
          },
        };
      },
    });

    const controller = new AbortController();
    const probe = probeProviderCapabilitiesWithCompletion(adapter, MODEL, controller.signal);
    const completionState = trackSettlement(probe.completion);

    await nextStarted.promise;
    expect(typeof capturedTrack).toBe('function');

    controller.abort();
    await expect(probe.result).rejects.toMatchObject({ kind: 'cancelled' });
    await returnStarted.promise;

    await flushMicrotasks();
    expect(completionState.settled).toBe(false);

    // Finish the pending stream read; delayed iterator closure is still outstanding.
    nextGate.resolve({ done: false, value: TEXT_EVENT });
    await flushMicrotasks();
    expect(completionState.settled).toBe(false);

    // Register extra cleanup work before iterator closure settles.
    capturedTrack?.(returnCleanup.promise);
    returnGate.resolve({ done: true, value: undefined });
    await flushMicrotasks();
    expect(completionState.settled).toBe(false);

    returnCleanup.resolve();
    await probe.completion;
    expect(completionState.outcome).toBe('fulfilled');
  });

  it('handles a cleanup rejection alongside another outstanding tracked operation', async () => {
    await withUnhandledRejectionCapture(async (unhandled) => {
      const invokeStarted = createDeferred<void>();
      const invokeGate = createDeferred<ProviderResponse<{ verdict: 'ok' }>>();
      const failingCleanup = createDeferred<void>();
      const otherCleanup = createDeferred<void>();
      let capturedTrack: ProviderCallOptions['trackCompletion'];

      const adapter = createFakeAdapter({
        onStructuredInvoke: async (_request, options) => {
          capturedTrack = options?.trackCompletion;
          invokeStarted.resolve();
          return (await invokeGate.promise) as ProviderResponse<never>;
        },
      });

      const controller = new AbortController();
      const probe = probeProviderCapabilitiesWithCompletion(adapter, MODEL, controller.signal);
      const completionState = trackSettlement(probe.completion);

      await invokeStarted.promise;
      controller.abort();
      await expect(probe.result).rejects.toMatchObject({ kind: 'cancelled' });

      capturedTrack?.(failingCleanup.promise);
      capturedTrack?.(otherCleanup.promise);
      invokeGate.resolve(structuredResponse(MODEL));

      failingCleanup.reject(new Error('synthetic late cleanup failure'));
      await flushEventLoop();

      expect(unhandled).toEqual([]);
      expect(completionState.settled).toBe(false);

      otherCleanup.resolve();
      await probe.completion;
      expect(completionState.outcome).toBe('fulfilled');
      expect(unhandled).toEqual([]);
    });
  });

  it('handles a rejecting iterator closure alongside another outstanding tracked cleanup', async () => {
    await withUnhandledRejectionCapture(async (unhandled) => {
      const nextStarted = createDeferred<void>();
      const nextGate = createDeferred<IteratorResult<ProviderStreamEvent>>({
        done: true,
        value: undefined,
      });
      const returnStarted = createDeferred<void>();
      const returnGate = createDeferred<IteratorResult<ProviderStreamEvent>>({
        done: true,
        value: undefined,
      });
      const otherCleanup = createDeferred<void>();

      const adapter = createFakeAdapter({
        onStream: (_request, options) => ({
          [Symbol.asyncIterator]() {
            return {
              next() {
                nextStarted.resolve();
                return nextGate.promise;
              },
              return() {
                options?.trackCompletion?.(otherCleanup.promise);
                returnStarted.resolve();
                return returnGate.promise;
              },
            };
          },
        }),
      });

      const controller = new AbortController();
      const probe = probeProviderCapabilitiesWithCompletion(adapter, MODEL, controller.signal);
      const completionState = trackSettlement(probe.completion);

      await nextStarted.promise;
      controller.abort();
      await expect(probe.result).rejects.toMatchObject({ kind: 'cancelled' });
      await returnStarted.promise;

      nextGate.resolve({ done: true, value: undefined });
      returnGate.reject(new Error('synthetic stream return failure'));
      await flushEventLoop();

      expect(unhandled).toEqual([]);
      expect(completionState.settled).toBe(false);

      otherCleanup.resolve();
      await probe.completion;
      expect(completionState.outcome).toBe('fulfilled');
      expect(unhandled).toEqual([]);
    });
  });

  it('drains a concurrent successful probe independently of a cancelled probe with late cleanup', async () => {
    await withUnhandledRejectionCapture(async (unhandled) => {
      const cancelledInvokeStarted = createDeferred<void>();
      const cancelledInvokeGate = createDeferred<ProviderResponse<{ verdict: 'ok' }>>();
      const cancelledLateCleanup = createDeferred<void>();
      const cancelledFailingCleanup = createDeferred<void>();
      let cancelledTrack: ProviderCallOptions['trackCompletion'];

      const successReturnStarted = createDeferred<void>();
      const successReturnGate = createDeferred<IteratorResult<ProviderStreamEvent>>({
        done: true,
        value: undefined,
      });

      const cancelledAdapter = createFakeAdapter({
        onStructuredInvoke: async (_request, options) => {
          cancelledTrack = options?.trackCompletion;
          cancelledInvokeStarted.resolve();
          return (await cancelledInvokeGate.promise) as ProviderResponse<never>;
        },
      });

      const successAdapter = createFakeAdapter({
        onStream: () => ({
          [Symbol.asyncIterator]() {
            const events = [TEXT_EVENT, COMPLETED_EVENT];
            let index = 0;
            return {
              async next() {
                if (index < events.length) {
                  const value = events[index]!;
                  index += 1;
                  return { done: false, value };
                }
                return { done: true, value: undefined };
              },
              return() {
                successReturnStarted.resolve();
                return successReturnGate.promise;
              },
            };
          },
        }),
      });

      const cancelledController = new AbortController();
      const successController = new AbortController();
      const cancelledProbe = probeProviderCapabilitiesWithCompletion(
        cancelledAdapter,
        MODEL,
        cancelledController.signal,
      );
      const successProbe = probeProviderCapabilitiesWithCompletion(
        successAdapter,
        MODEL,
        successController.signal,
      );

      const cancelledCompletionState = trackSettlement(cancelledProbe.completion);
      const successCompletionState = trackSettlement(successProbe.completion);

      await cancelledInvokeStarted.promise;
      cancelledController.abort();
      await expect(cancelledProbe.result).rejects.toMatchObject({ kind: 'cancelled' });

      cancelledTrack?.(cancelledFailingCleanup.promise);
      cancelledTrack?.(cancelledLateCleanup.promise);
      cancelledInvokeGate.resolve(structuredResponse(MODEL));
      cancelledFailingCleanup.reject(new Error('synthetic concurrent cleanup failure'));

      await successReturnStarted.promise;
      await expect(successProbe.result).resolves.toMatchObject({
        profile: 'ctr-provider-text-json/v1',
        evidence: 'adapter-invocation',
        provider: 'mock',
        model: MODEL,
        checks: [
          'invalid_request_rejection',
          'pre_cancel_rejection',
          'structured_invoke',
          'stream_completion',
        ],
        unsupported: ['tool_calls'],
        usage: {
          inputTokens: USAGE.inputTokens * 2,
          outputTokens: USAGE.outputTokens * 2,
        },
      });

      await flushMicrotasks();
      expect(successCompletionState.settled).toBe(false);
      expect(cancelledCompletionState.settled).toBe(false);

      successReturnGate.resolve({ done: true, value: undefined });
      await successProbe.completion;
      expect(successCompletionState.outcome).toBe('fulfilled');

      await flushEventLoop();
      expect(cancelledCompletionState.settled).toBe(false);
      expect(unhandled).toEqual([]);

      cancelledLateCleanup.resolve();
      await cancelledProbe.completion;
      expect(cancelledCompletionState.outcome).toBe('fulfilled');
      expect(unhandled).toEqual([]);
    });
  });
});
