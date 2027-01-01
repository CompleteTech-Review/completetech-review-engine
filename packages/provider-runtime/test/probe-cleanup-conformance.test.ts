import {
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderStreamEvent,
} from '@ctr/core';
import { describe, expect, it } from 'vitest';
import { probeProviderCapabilitiesWithCompletion } from '../src/probe.js';

const MODEL = 'synthetic-model';
const USAGE = { inputTokens: 2, outputTokens: 3 };
const SUCCESS: ProviderStreamEvent = {
  type: 'completed',
  finishReason: 'stop',
  usage: USAGE,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function fixture(options: { cancelNext?: boolean; invalidStream?: boolean } = {}) {
  const invokeCleanup = deferred<void>();
  const nestedCleanup = deferred<void>();
  const streamCleanup = deferred<void>();
  const iteratorCleanup = deferred<void>();
  const lateRegistered = deferred<void>();
  const returnCalled = deferred<void>();
  const nextStarted = deferred<void>();
  let returnCalls = 0;
  let invokeCount = 0;
  const register = (work: Promise<unknown>) => work;

  const adapter: ProviderAdapter = {
    provider: 'mock',
    capabilities: { streaming: true, structuredOutput: true },
    async invoke<T>(request: ProviderRequest<T>, call?: ProviderCallOptions) {
      invokeCount += 1;
      if (request.structuredOutput?.name === '') {
        throw new ProviderError({ provider: 'mock', kind: 'invalid_request' });
      }
      if (call?.signal?.aborted) {
        throw new ProviderError({ provider: 'mock', kind: 'cancelled' });
      }
      if (!request.structuredOutput) {
        throw new ProviderError({ provider: 'mock', kind: 'invalid_request' });
      }
      call?.trackCompletion?.(register(invokeCleanup.promise));
      return {
        provider: 'mock',
        model: request.model,
        text: '{"verdict":"ok"}',
        output: { verdict: 'ok' } as T,
        finishReason: 'stop',
        usage: USAGE,
      };
    },
    stream(_request, call) {
      call?.trackCompletion?.(register(streamCleanup.promise));
      call?.trackCompletion?.(register(nestedCleanup.promise));
      lateRegistered.resolve();
      let index = 0;
      return {
        [Symbol.asyncIterator]() {
          return {
            next: () => {
              index += 1;
              if (options.cancelNext && index === 1) {
                nextStarted.resolve();
                return new Promise<IteratorResult<ProviderStreamEvent>>((_resolve, reject) => {
                  const signal = call?.signal;
                  if (!signal) return;
                  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                });
              }
              if (index === 1) {
                return Promise.resolve<IteratorResult<ProviderStreamEvent>>({
                  done: false,
                  value: { type: 'text_delta', text: 'ok' },
                });
              }
              if (index === 2) {
                const value: ProviderStreamEvent = options.invalidStream
                  ? ({
                      type: 'completed',
                      finishReason: 'error',
                      usage: USAGE,
                    } as unknown as ProviderStreamEvent)
                  : SUCCESS;
                return Promise.resolve<IteratorResult<ProviderStreamEvent>>({
                  done: false,
                  value,
                });
              }
              return Promise.resolve<IteratorResult<ProviderStreamEvent>>({
                done: true,
                value: undefined,
              });
            },
            return: () => {
              returnCalls += 1;
              returnCalled.resolve();
              return iteratorCleanup.promise.then(() => ({
                done: true as const,
                value: undefined,
              }));
            },
          };
        },
      };
    },
  };
  return {
    adapter,
    invokeCleanup,
    nestedCleanup,
    streamCleanup,
    iteratorCleanup,
    lateRegistered,
    returnCalled,
    nextStarted,
    get returnCalls() {
      return returnCalls;
    },
    get invokeCount() {
      return invokeCount;
    },
  };
}

async function expectPending(completion: Promise<void>) {
  let settled = false;
  void completion.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
}

describe('provider probe adapter cleanup completion contract', () => {
  it.each(['invoke-first', 'iterator-first'] as const)(
    'holds completion through independent cleanup in %s release order',
    async (order) => {
      const state = fixture();
      const probe = probeProviderCapabilitiesWithCompletion(state.adapter, MODEL);
      const result = await probe.result;
      expect(result.usage).toEqual({ inputTokens: 4, outputTokens: 6 });
      await state.returnCalled.promise;
      await expectPending(probe.completion);

      if (order === 'invoke-first') {
        state.invokeCleanup.resolve();
        await state.lateRegistered.promise;
        state.iteratorCleanup.resolve();
        await expectPending(probe.completion);
        state.streamCleanup.resolve();
        state.nestedCleanup.resolve();
      } else {
        state.iteratorCleanup.resolve();
        state.streamCleanup.resolve();
        await expectPending(probe.completion);
        state.invokeCleanup.resolve();
        await state.lateRegistered.promise;
        state.nestedCleanup.resolve();
      }

      await probe.completion;
      expect(state.returnCalls).toBe(1);
      expect(state.invokeCount).toBe(3);
    },
  );

  it('returns a sanitized failure without a receipt while cleanup drains', async () => {
    const state = fixture({ invalidStream: true });
    const probe = probeProviderCapabilitiesWithCompletion(state.adapter, MODEL);
    await expect(probe.result).rejects.toMatchObject({ kind: 'output_invalid' });
    await state.returnCalled.promise;
    await expectPending(probe.completion);
    state.invokeCleanup.resolve();
    await state.lateRegistered.promise;
    state.streamCleanup.resolve();
    state.iteratorCleanup.resolve();
    await expectPending(probe.completion);
    state.nestedCleanup.resolve();
    await probe.completion;
    expect(state.returnCalls).toBe(1);
  });

  it('drains a rejected adapter cleanup without exposing its error', async () => {
    const state = fixture();
    const probe = probeProviderCapabilitiesWithCompletion(state.adapter, MODEL);
    await expect(probe.result).resolves.toMatchObject({ profile: 'ctr-provider-text-json/v1' });
    await state.returnCalled.promise;
    state.invokeCleanup.reject(new Error('private cleanup detail'));
    state.nestedCleanup.resolve();
    state.streamCleanup.resolve();
    state.iteratorCleanup.resolve();
    await expect(probe.completion).resolves.toBeUndefined();
    expect(state.returnCalls).toBe(1);
  });

  it('cancels a pending next call and closes the iterator once', async () => {
    const state = fixture({ cancelNext: true });
    const controller = new AbortController();
    const probe = probeProviderCapabilitiesWithCompletion(state.adapter, MODEL, controller.signal);
    await state.nextStarted.promise;
    controller.abort();
    await expect(probe.result).rejects.toMatchObject({ kind: 'cancelled' });
    await state.returnCalled.promise;
    await expectPending(probe.completion);
    state.invokeCleanup.resolve();
    await state.lateRegistered.promise;
    state.streamCleanup.resolve();
    state.iteratorCleanup.resolve();
    state.nestedCleanup.resolve();
    await probe.completion;
    expect(state.returnCalls).toBe(1);
  });
});
