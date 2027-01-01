import {
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderStreamEvent,
  type ProviderUsage,
} from '@ctr/core';
import { afterEach, describe, expect, it } from 'vitest';
import { probeProviderCapabilitiesWithCompletion } from '../src/probe.js';

const CANCELLED_MODEL = 'synthetic-model-cancelled';
const SUCCESS_MODEL = 'synthetic-model-success';

const CANCELLED_INVOKE_USAGE: ProviderUsage = { inputTokens: 11, outputTokens: 7 };
const CANCELLED_STREAM_USAGE: ProviderUsage = { inputTokens: 13, outputTokens: 5 };
const SUCCESS_INVOKE_USAGE: ProviderUsage = { inputTokens: 3, outputTokens: 2 };
const SUCCESS_STREAM_USAGE: ProviderUsage = { inputTokens: 4, outputTokens: 6 };
const EXPECTED_SUCCESS_USAGE: ProviderUsage = {
  inputTokens: SUCCESS_INVOKE_USAGE.inputTokens + SUCCESS_STREAM_USAGE.inputTokens,
  outputTokens: SUCCESS_INVOKE_USAGE.outputTokens + SUCCESS_STREAM_USAGE.outputTokens,
};

interface Deferred<T = void> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
  readonly reject: (reason?: unknown) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface CallState {
  readonly model: string;
  readonly invokeUsage: ProviderUsage;
  readonly streamUsage: ProviderUsage;
  readonly streamText: string;
  readonly invokeCleanup: Deferred;
  readonly nestedInvokeCleanup: Deferred;
  readonly streamCleanup: Deferred;
  readonly nestedStreamCleanup: Deferred;
  readonly streamActive: Deferred;
  readonly streamContinue: Deferred;
  readonly iteratorCleanup: Deferred;
  readonly iteratorCleanupStarted: Deferred;
  invokeCleanupRegistered: boolean;
  nestedInvokeCleanupRegistered: boolean;
  streamCleanupRegistered: boolean;
  nestedStreamCleanupRegistered: boolean;
  streamCompletedYielded: boolean;
  iteratorClosed: boolean;
  invokeTrackFn?: ProviderCallOptions['trackCompletion'];
  streamTrackFn?: ProviderCallOptions['trackCompletion'];
}

function createCallState(
  model: string,
  invokeUsage: ProviderUsage,
  streamUsage: ProviderUsage,
  streamText: string,
): CallState {
  return {
    model,
    invokeUsage,
    streamUsage,
    streamText,
    invokeCleanup: deferred(),
    nestedInvokeCleanup: deferred(),
    streamCleanup: deferred(),
    nestedStreamCleanup: deferred(),
    streamActive: deferred(),
    streamContinue: deferred(),
    iteratorCleanup: deferred(),
    iteratorCleanupStarted: deferred(),
    invokeCleanupRegistered: false,
    nestedInvokeCleanupRegistered: false,
    streamCleanupRegistered: false,
    nestedStreamCleanupRegistered: false,
    streamCompletedYielded: false,
    iteratorClosed: false,
  };
}

function createScriptedAdapter(states: ReadonlyMap<string, CallState>): ProviderAdapter {
  const getState = (model: string): CallState => {
    const state = states.get(model);
    if (!state) throw new Error(`Unexpected synthetic model: ${model}`);
    return state;
  };

  return {
    provider: 'mock',
    capabilities: { streaming: true, structuredOutput: true },
    async invoke<T>(request: ProviderRequest<T>, options?: ProviderCallOptions) {
      if (options?.signal?.aborted) {
        throw new ProviderError({ provider: 'mock', kind: 'cancelled' });
      }
      if (request.structuredOutput?.name === '') {
        throw new ProviderError({ provider: 'mock', kind: 'invalid_request' });
      }
      const state = getState(request.model);
      if (request.structuredOutput) {
        state.invokeTrackFn = options?.trackCompletion;
        state.invokeCleanupRegistered = true;
        const invokeTask = state.invokeCleanup.promise.then(() => {
          state.nestedInvokeCleanupRegistered = true;
          options?.trackCompletion?.(state.nestedInvokeCleanup.promise);
        });
        options?.trackCompletion?.(invokeTask);
      }
      const text = request.structuredOutput ? '{"verdict":"ok"}' : 'ok';
      return {
        provider: 'mock',
        model: request.model,
        text,
        output: request.structuredOutput ? ({ verdict: 'ok' } as T) : undefined,
        finishReason: 'stop',
        usage: state.invokeUsage,
      };
    },
    stream(
      request: ProviderRequest,
      options?: ProviderCallOptions,
    ): AsyncIterable<ProviderStreamEvent> {
      const state = getState(request.model);
      state.streamTrackFn = options?.trackCompletion;
      state.streamCleanupRegistered = true;
      const streamTask = state.streamCleanup.promise.then(() => {
        state.nestedStreamCleanupRegistered = true;
        options?.trackCompletion?.(state.nestedStreamCleanup.promise);
      });
      options?.trackCompletion?.(streamTask);

      const onAbort = () => {
        state.streamContinue.resolve();
      };
      options?.signal?.addEventListener('abort', onAbort, { once: true });

      return {
        [Symbol.asyncIterator](): AsyncIterator<ProviderStreamEvent> {
          let step = 0;
          return {
            async next(): Promise<IteratorResult<ProviderStreamEvent>> {
              if (step === 0) {
                step = 1;
                return { done: false, value: { type: 'text_delta', text: state.streamText } };
              }
              if (step === 1) {
                step = 2;
                state.streamActive.resolve();
                await state.streamContinue.promise;
                if (options?.signal?.aborted) {
                  return { done: true, value: undefined };
                }
                state.streamCompletedYielded = true;
                return {
                  done: false,
                  value: {
                    type: 'completed',
                    finishReason: 'stop',
                    usage: state.streamUsage,
                  },
                };
              }
              return { done: true, value: undefined };
            },
            async return(): Promise<IteratorResult<ProviderStreamEvent>> {
              options?.signal?.removeEventListener('abort', onAbort);
              state.iteratorClosed = true;
              state.iteratorCleanupStarted.resolve();
              await state.iteratorCleanup.promise;
              return { done: true, value: undefined };
            },
          };
        },
      };
    },
  };
}

function observeSettlement(promise: Promise<void>) {
  let settled = false;
  void promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  return () => settled;
}

async function flushMicrotasks(turns = 12): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

async function flushUnhandledRejections(): Promise<void> {
  await flushMicrotasks();
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

function expectPassingReceipt(
  receipt: Awaited<ReturnType<typeof probeProviderCapabilitiesWithCompletion>['result']>,
  model: string,
  usage: ProviderUsage,
) {
  expect(receipt).toMatchObject({
    profile: 'ctr-provider-text-json/v1',
    evidence: 'adapter-invocation',
    provider: 'mock',
    model,
    checks: [
      'invalid_request_rejection',
      'pre_cancel_rejection',
      'structured_invoke',
      'stream_completion',
    ],
    unsupported: ['tool_calls'],
    notExercised: ['live_error_conditions', 'cache_hit', 'terms_eligibility', 'retention'],
    usage,
  });
}

describe('probeProviderCapabilitiesWithCompletion overlapping cleanup ownership', () => {
  const unhandledRejections: unknown[] = [];
  const onUnhandledRejection = (reason: unknown) => {
    unhandledRejections.push(reason);
  };

  afterEach(() => {
    process.off('unhandledRejection', onUnhandledRejection);
    unhandledRejections.length = 0;
  });

  it('drains only each call’s own work when cancelled closes iterator before tracked work and success closes tracked work before iterator', async () => {
    process.on('unhandledRejection', onUnhandledRejection);

    const cancelledState = createCallState(
      CANCELLED_MODEL,
      CANCELLED_INVOKE_USAGE,
      CANCELLED_STREAM_USAGE,
      'cancelled-partial',
    );
    const successState = createCallState(
      SUCCESS_MODEL,
      SUCCESS_INVOKE_USAGE,
      SUCCESS_STREAM_USAGE,
      'ok',
    );
    const adapter = createScriptedAdapter(
      new Map([
        [CANCELLED_MODEL, cancelledState],
        [SUCCESS_MODEL, successState],
      ]),
    );

    const cancelController = new AbortController();
    const cancelledProbe = probeProviderCapabilitiesWithCompletion(
      adapter,
      CANCELLED_MODEL,
      cancelController.signal,
    );
    const successProbe = probeProviderCapabilitiesWithCompletion(adapter, SUCCESS_MODEL);

    const isCancelledDone = observeSettlement(cancelledProbe.completion);
    const isSuccessDone = observeSettlement(successProbe.completion);

    // Wait until both calls have active stream iterators on the shared adapter.
    await Promise.all([cancelledState.streamActive.promise, successState.streamActive.promise]);
    expect(cancelledState.invokeCleanupRegistered).toBe(true);
    expect(cancelledState.streamCleanupRegistered).toBe(true);
    expect(successState.invokeCleanupRegistered).toBe(true);
    expect(successState.streamCleanupRegistered).toBe(true);
    expect(cancelledState.invokeTrackFn).not.toBe(successState.invokeTrackFn);
    expect(cancelledState.streamTrackFn).not.toBe(successState.streamTrackFn);

    // Cancel one while its iterator is active and finish the other normally.
    cancelController.abort();
    successState.streamContinue.resolve();

    let cancelledReceiptProduced = false;
    const cancelledOutcome = cancelledProbe.result.then(() => {
      cancelledReceiptProduced = true;
    });
    await expect(cancelledOutcome).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ProviderError && error.provider === 'mock' && error.kind === 'cancelled',
    );
    expect(cancelledReceiptProduced).toBe(false);
    expect(cancelledState.streamCompletedYielded).toBe(false);

    const receipt = await successProbe.result;
    expectPassingReceipt(receipt, SUCCESS_MODEL, EXPECTED_SUCCESS_USAGE);

    await Promise.all([
      cancelledState.iteratorCleanupStarted.promise,
      successState.iteratorCleanupStarted.promise,
    ]);
    await flushMicrotasks();
    expect(isCancelledDone()).toBe(false);
    expect(isSuccessDone()).toBe(false);

    // Cancelled call: release iterator closure FIRST, before tracked/nested work.
    cancelledState.iteratorCleanup.resolve();
    await flushMicrotasks();
    expect(cancelledState.iteratorClosed).toBe(true);
    expect(isCancelledDone()).toBe(false);

    // Reject cancelled stream cleanup; it must not surface as an unhandled rejection.
    const cleanupSentinel = new Error('SYNTHETIC_CLEANUP_FAILURE_CANCELLED');
    cancelledState.streamCleanup.reject(cleanupSentinel);
    cancelledState.invokeCleanup.resolve();
    await flushMicrotasks();
    // Nested cleanup registered while invokeCleanup settles keeps only cancelled completion open.
    expect(cancelledState.nestedInvokeCleanupRegistered).toBe(true);
    expect(isCancelledDone()).toBe(false);
    expect(isSuccessDone()).toBe(false);

    cancelledState.nestedInvokeCleanup.resolve();
    await cancelledProbe.completion;
    expect(isCancelledDone()).toBe(true);
    // Successful call's completion must still be blocked on its own work.
    expect(isSuccessDone()).toBe(false);

    // Successful call: release tracked/nested work FIRST, before iterator closure.
    successState.invokeCleanup.resolve();
    successState.streamCleanup.resolve();
    await flushMicrotasks();
    expect(successState.nestedInvokeCleanupRegistered).toBe(true);
    expect(successState.nestedStreamCleanupRegistered).toBe(true);
    expect(isSuccessDone()).toBe(false);

    successState.nestedInvokeCleanup.resolve();
    successState.nestedStreamCleanup.resolve();
    await flushMicrotasks();
    // Still blocked on its own iterator closure.
    expect(isSuccessDone()).toBe(false);

    successState.iteratorCleanup.resolve();
    await successProbe.completion;
    expect(isSuccessDone()).toBe(true);

    await flushUnhandledRejections();
    expect(unhandledRejections).toEqual([]);
  });

  it('drains only each call’s own work in the opposite release order with rejected nested and iterator cleanups', async () => {
    process.on('unhandledRejection', onUnhandledRejection);

    const cancelledState = createCallState(
      CANCELLED_MODEL,
      CANCELLED_INVOKE_USAGE,
      CANCELLED_STREAM_USAGE,
      'cancelled-partial',
    );
    const successState = createCallState(
      SUCCESS_MODEL,
      SUCCESS_INVOKE_USAGE,
      SUCCESS_STREAM_USAGE,
      'ok',
    );
    const adapter = createScriptedAdapter(
      new Map([
        [CANCELLED_MODEL, cancelledState],
        [SUCCESS_MODEL, successState],
      ]),
    );

    const cancelController = new AbortController();
    const cancelledProbe = probeProviderCapabilitiesWithCompletion(
      adapter,
      CANCELLED_MODEL,
      cancelController.signal,
    );
    const successProbe = probeProviderCapabilitiesWithCompletion(adapter, SUCCESS_MODEL);

    const isCancelledDone = observeSettlement(cancelledProbe.completion);
    const isSuccessDone = observeSettlement(successProbe.completion);

    await Promise.all([cancelledState.streamActive.promise, successState.streamActive.promise]);

    cancelController.abort();
    successState.streamContinue.resolve();

    await expect(cancelledProbe.result).rejects.toMatchObject({
      provider: 'mock',
      kind: 'cancelled',
    });
    const receipt = await successProbe.result;
    expectPassingReceipt(receipt, SUCCESS_MODEL, EXPECTED_SUCCESS_USAGE);

    await Promise.all([
      cancelledState.iteratorCleanupStarted.promise,
      successState.iteratorCleanupStarted.promise,
    ]);

    // Successful call: release iterator closure FIRST (with rejection), before tracked work.
    successState.iteratorCleanup.reject(new Error('SYNTHETIC_ITERATOR_CLEANUP_FAILURE_SUCCESS'));
    await flushMicrotasks();
    expect(isSuccessDone()).toBe(false);

    successState.invokeCleanup.resolve();
    successState.streamCleanup.resolve();
    await flushMicrotasks();
    expect(successState.nestedInvokeCleanupRegistered).toBe(true);
    expect(successState.nestedStreamCleanupRegistered).toBe(true);
    expect(isSuccessDone()).toBe(false);

    successState.nestedInvokeCleanup.reject(new Error('SYNTHETIC_NESTED_CLEANUP_FAILURE_SUCCESS'));
    successState.nestedStreamCleanup.resolve();
    await successProbe.completion;
    expect(isSuccessDone()).toBe(true);
    // Cancelled call's completion must remain open because its own work is pending.
    expect(isCancelledDone()).toBe(false);

    // Cancelled call: release tracked/nested work FIRST, before iterator closure.
    cancelledState.invokeCleanup.resolve();
    cancelledState.streamCleanup.resolve();
    await flushMicrotasks();
    expect(cancelledState.nestedInvokeCleanupRegistered).toBe(true);
    expect(cancelledState.nestedStreamCleanupRegistered).toBe(true);
    expect(isCancelledDone()).toBe(false);

    cancelledState.nestedInvokeCleanup.resolve();
    cancelledState.nestedStreamCleanup.reject(
      new Error('SYNTHETIC_NESTED_CLEANUP_FAILURE_CANCELLED'),
    );
    await flushMicrotasks();
    // Still blocked on its own iterator closure.
    expect(isCancelledDone()).toBe(false);

    cancelledState.iteratorCleanup.resolve();
    await cancelledProbe.completion;
    expect(isCancelledDone()).toBe(true);

    await flushUnhandledRejections();
    expect(unhandledRejections).toEqual([]);
  });
});
