import {
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderStreamEvent,
} from '@ctr/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { probeProviderCapabilitiesWithCompletion } from '../src/probe.js';

const USAGE = { inputTokens: 1, outputTokens: 1 };
const STREAM_USAGE = { inputTokens: 2, outputTokens: 3 };
const TEXT: ProviderStreamEvent = { type: 'text_delta', text: 'ok' };
const COMPLETED: ProviderStreamEvent = {
  type: 'completed',
  finishReason: 'stop',
  usage: STREAM_USAGE,
};

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

interface Settlement<T> {
  settled: boolean;
  status?: 'fulfilled' | 'rejected';
  value?: T;
  reason?: unknown;
}

function observe<T>(promise: Promise<T>): Settlement<T> {
  const state: Settlement<T> = { settled: false };
  void promise.then(
    (value) => {
      state.settled = true;
      state.status = 'fulfilled';
      state.value = value;
    },
    (reason: unknown) => {
      state.settled = true;
      state.status = 'rejected';
      state.reason = reason;
    },
  );
  return state;
}

function createSyntheticAdapter(
  createStream: (
    request: ProviderRequest<unknown>,
    options?: ProviderCallOptions,
  ) => AsyncIterable<ProviderStreamEvent>,
  hooks?: {
    onInvoke?: (request: ProviderRequest<unknown>, options?: ProviderCallOptions) => void;
  },
): ProviderAdapter {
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
      hooks?.onInvoke?.(request, options);
      const text = request.structuredOutput ? '{"verdict":"ok"}' : 'ok';
      return {
        provider: 'mock',
        model: request.model,
        text,
        output: request.structuredOutput ? ({ verdict: 'ok' } as T) : undefined,
        finishReason: 'stop',
        usage: USAGE,
      };
    },
    stream(request: ProviderRequest<unknown>, options?: ProviderCallOptions) {
      return createStream(request, options);
    },
  };
}

function createInstrumentedIterable(handlers: {
  next: (index: number) => Promise<IteratorResult<ProviderStreamEvent>>;
  onReturn: () => Promise<IteratorResult<ProviderStreamEvent>>;
}): {
  iterable: AsyncIterable<ProviderStreamEvent>;
  stats: { nextCalls: number; returnCalls: number };
} {
  const stats = { nextCalls: 0, returnCalls: 0 };
  const iterable: AsyncIterable<ProviderStreamEvent> = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          const callIndex = stats.nextCalls;
          stats.nextCalls += 1;
          return handlers.next(callIndex);
        },
        return() {
          stats.returnCalls += 1;
          return handlers.onReturn();
        },
      };
    },
  };
  return { iterable, stats };
}

describe('probeProviderCapabilitiesWithCompletion nested cleanup draining', () => {
  let unhandled: unknown[];
  const onUnhandledRejection = (reason: unknown) => {
    unhandled.push(reason);
  };

  beforeEach(() => {
    unhandled = [];
    process.on('unhandledRejection', onUnhandledRejection);
  });

  afterEach(() => {
    process.off('unhandledRejection', onUnhandledRejection);
    expect(unhandled).toEqual([]);
  });

  it('waits for nested cleanup registered as the first tracked task finishes after success', async () => {
    const firstGate = deferred<void>();
    const secondRegistered = deferred<void>();
    const secondCleanup = deferred<void>();
    const returnStarted = deferred<void>();
    const returnCleanup = deferred<void>();
    let capturedTrack: ProviderCallOptions['trackCompletion'];

    const script: ProviderStreamEvent[] = [TEXT, COMPLETED];
    const { iterable, stats } = createInstrumentedIterable({
      async next(index) {
        if (index < script.length) return { done: false, value: script[index]! };
        return { done: true, value: undefined };
      },
      async onReturn() {
        returnStarted.resolve();
        await returnCleanup.promise;
        return { done: true, value: undefined };
      },
    });

    const adapter = createSyntheticAdapter((_request, options) => {
      capturedTrack = options?.trackCompletion;
      if (!capturedTrack) throw new Error('expected trackCompletion callback');
      const track = capturedTrack;
      const firstTask = firstGate.promise.then(() => {
        track(secondCleanup.promise);
        secondRegistered.resolve();
      });
      track(firstTask);
      return iterable;
    });

    const probe = probeProviderCapabilitiesWithCompletion(adapter, 'synthetic-nested-success');
    const resultState = observe(probe.result);
    const completionState = observe(probe.completion);

    const receipt = await probe.result;
    await returnStarted.promise;
    await flushMicrotasks();

    expect(resultState.settled).toBe(true);
    expect(receipt).toMatchObject({
      profile: 'ctr-provider-text-json/v1',
      provider: 'mock',
      model: 'synthetic-nested-success',
      evidence: 'adapter-invocation',
      usage: { inputTokens: 3, outputTokens: 4 },
    });
    expect(stats.returnCalls).toBe(1);
    expect(completionState.settled).toBe(false);

    returnCleanup.resolve();
    await flushMicrotasks();
    expect(completionState.settled).toBe(false);

    firstGate.resolve();
    await secondRegistered.promise;
    await flushMicrotasks();
    // firstTask has finished, but secondCleanup registered inside it is still pending.
    expect(completionState.settled).toBe(false);

    secondCleanup.resolve();
    await probe.completion;
    expect(completionState.settled).toBe(true);
    expect(completionState.status).toBe('fulfilled');
  });

  it('waits when nested cleanup settles before the first pending task', async () => {
    const registerSecondGate = deferred<void>();
    const secondRegistered = deferred<void>();
    const firstHold = deferred<void>();
    const secondCleanup = deferred<void>();
    const returnStarted = deferred<void>();
    const returnCleanup = deferred<void>();

    const script: ProviderStreamEvent[] = [TEXT, COMPLETED];
    const { iterable, stats } = createInstrumentedIterable({
      async next(index) {
        if (index < script.length) return { done: false, value: script[index]! };
        return { done: true, value: undefined };
      },
      async onReturn() {
        returnStarted.resolve();
        await returnCleanup.promise;
        return { done: true, value: undefined };
      },
    });

    const adapter = createSyntheticAdapter((_request, options) => {
      const track = options?.trackCompletion;
      if (!track) throw new Error('expected trackCompletion callback');
      const firstTask = (async () => {
        await registerSecondGate.promise;
        track(secondCleanup.promise);
        secondRegistered.resolve();
        await firstHold.promise;
      })();
      track(firstTask);
      return iterable;
    });

    const probe = probeProviderCapabilitiesWithCompletion(adapter, 'synthetic-opposite-order');
    const completionState = observe(probe.completion);

    await expect(probe.result).resolves.toMatchObject({
      profile: 'ctr-provider-text-json/v1',
      model: 'synthetic-opposite-order',
    });
    await returnStarted.promise;
    await flushMicrotasks();
    expect(stats.returnCalls).toBe(1);
    expect(completionState.settled).toBe(false);

    registerSecondGate.resolve();
    await secondRegistered.promise;
    await flushMicrotasks();
    expect(completionState.settled).toBe(false);

    // Opposite order: settle second cleanup before first task and return cleanup.
    secondCleanup.resolve();
    await flushMicrotasks();
    expect(completionState.settled).toBe(false);

    returnCleanup.resolve();
    await flushMicrotasks();
    expect(completionState.settled).toBe(false);

    firstHold.resolve();
    await probe.completion;
    expect(completionState.settled).toBe(true);
    expect(completionState.status).toBe('fulfilled');
  });

  it.each([
    {
      name: 'non-stop finishReason',
      script: [
        TEXT,
        { type: 'completed', finishReason: 'length', usage: STREAM_USAGE } as ProviderStreamEvent,
      ],
    },
    {
      name: 'outputTokens over probe budget',
      script: [
        TEXT,
        {
          type: 'completed',
          finishReason: 'stop',
          usage: { inputTokens: 1, outputTokens: 65 },
        } as ProviderStreamEvent,
      ],
    },
    {
      name: 'event emitted after completed',
      script: [TEXT, COMPLETED, TEXT],
    },
  ])(
    'rejects invalid terminal event ($name) and drains nested and rejected cleanups',
    async ({ script }) => {
      const firstGate = deferred<void>();
      const secondRegistered = deferred<void>();
      const secondCleanup = deferred<void>();
      const returnStarted = deferred<void>();
      const returnCleanup = deferred<void>();

      const { iterable, stats } = createInstrumentedIterable({
        async next(index) {
          if (index < script.length) return { done: false, value: script[index]! };
          return { done: true, value: undefined };
        },
        async onReturn() {
          returnStarted.resolve();
          await returnCleanup.promise;
          return { done: true, value: undefined };
        },
      });

      const adapter = createSyntheticAdapter((_request, options) => {
        const track = options?.trackCompletion;
        if (!track) throw new Error('expected trackCompletion callback');
        const firstTask = firstGate.promise.then(() => {
          track(secondCleanup.promise);
          secondRegistered.resolve();
          throw new Error('first cleanup rejected');
        });
        track(firstTask);
        return iterable;
      });

      const probe = probeProviderCapabilitiesWithCompletion(adapter, 'synthetic-invalid-terminal');
      const resultState = observe(probe.result);
      const completionState = observe(probe.completion);

      await expect(probe.result).rejects.toMatchObject({ kind: 'output_invalid' });
      expect(resultState.status).toBe('rejected');
      expect(resultState.reason).toBeInstanceOf(ProviderError);

      await returnStarted.promise;
      await flushMicrotasks();
      expect(stats.returnCalls).toBe(1);
      expect(completionState.settled).toBe(false);

      firstGate.resolve();
      await secondRegistered.promise;
      await flushMicrotasks();
      // firstTask registered secondCleanup and rejected; drain must wait for both remaining tasks.
      expect(completionState.settled).toBe(false);

      returnCleanup.reject(new Error('iterator return rejected'));
      await flushMicrotasks();
      expect(completionState.settled).toBe(false);

      secondCleanup.resolve();
      await probe.completion;
      expect(completionState.settled).toBe(true);
      expect(completionState.status).toBe('fulfilled');
    },
  );

  it('handles caller cancellation during iteration with delayed return and nested rejected cleanup', async () => {
    const controller = new AbortController();
    const secondNextStarted = deferred<void>();
    const blockedNext = deferred<IteratorResult<ProviderStreamEvent>>();
    const returnStarted = deferred<void>();
    const returnGate = deferred<void>();
    const nestedRegistered = deferred<void>();
    const nestedCleanup = deferred<void>();
    const returnCleanup = deferred<void>();
    let capturedTrack: ProviderCallOptions['trackCompletion'];

    const { iterable, stats } = createInstrumentedIterable({
      async next(index) {
        if (index === 0) return { done: false, value: TEXT };
        secondNextStarted.resolve();
        return blockedNext.promise;
      },
      async onReturn() {
        returnStarted.resolve();
        await returnGate.promise;
        capturedTrack?.(nestedCleanup.promise);
        nestedRegistered.resolve();
        await returnCleanup.promise;
        return { done: true, value: undefined };
      },
    });

    const adapter = createSyntheticAdapter((_request, options) => {
      capturedTrack = options?.trackCompletion;
      return iterable;
    });

    const probe = probeProviderCapabilitiesWithCompletion(
      adapter,
      'synthetic-cancelled-stream',
      controller.signal,
    );
    const resultState = observe(probe.result);
    const completionState = observe(probe.completion);

    await secondNextStarted.promise;
    expect(resultState.settled).toBe(false);

    controller.abort();
    await expect(probe.result).rejects.toMatchObject({ kind: 'cancelled' });
    expect(resultState.status).toBe('rejected');
    expect(resultState.reason).toBeInstanceOf(ProviderError);

    await returnStarted.promise;
    await flushMicrotasks();
    expect(stats.returnCalls).toBe(1);
    expect(completionState.settled).toBe(false);

    // Unblock the abandoned stream.next() call first.
    blockedNext.resolve({ done: true, value: undefined });
    await flushMicrotasks();
    expect(completionState.settled).toBe(false);

    // Release return() enough to register nested cleanup, then reject return().
    returnGate.resolve();
    await nestedRegistered.promise;
    returnCleanup.reject(new Error('delayed return cleanup failed'));
    await flushMicrotasks();
    expect(completionState.settled).toBe(false);

    // Reject the nested cleanup as well; completion resolves without unhandled rejections.
    nestedCleanup.reject(new Error('nested cleanup failed'));
    await probe.completion;
    expect(completionState.settled).toBe(true);
    expect(completionState.status).toBe('fulfilled');
  });

  it('drains a simultaneous independent probe normally while another waits on nested cleanup', async () => {
    const slowFirstGate = deferred<void>();
    const slowSecondRegistered = deferred<void>();
    const slowSecondCleanup = deferred<void>();
    const slowReturnStarted = deferred<void>();
    const slowReturnCleanup = deferred<void>();

    const slowScript: ProviderStreamEvent[] = [TEXT, COMPLETED];
    const slowStream = createInstrumentedIterable({
      async next(index) {
        if (index < slowScript.length) return { done: false, value: slowScript[index]! };
        return { done: true, value: undefined };
      },
      async onReturn() {
        slowReturnStarted.resolve();
        await slowReturnCleanup.promise;
        return { done: true, value: undefined };
      },
    });

    const slowAdapter = createSyntheticAdapter((_request, options) => {
      const track = options?.trackCompletion;
      if (!track) throw new Error('expected trackCompletion callback');
      const firstTask = slowFirstGate.promise.then(() => {
        track(slowSecondCleanup.promise);
        slowSecondRegistered.resolve();
      });
      track(firstTask);
      return slowStream.iterable;
    });

    const fastScript: ProviderStreamEvent[] = [
      { type: 'text_delta', text: 'ok' },
      {
        type: 'completed',
        finishReason: 'stop',
        usage: { inputTokens: 4, outputTokens: 2 },
      },
    ];
    const fastStream = createInstrumentedIterable({
      async next(index) {
        if (index < fastScript.length) return { done: false, value: fastScript[index]! };
        return { done: true, value: undefined };
      },
      async onReturn() {
        return { done: true, value: undefined };
      },
    });
    const fastAdapter = createSyntheticAdapter(() => fastStream.iterable);

    const slowProbe = probeProviderCapabilitiesWithCompletion(slowAdapter, 'synthetic-slow');
    const slowCompletionState = observe(slowProbe.completion);

    await expect(slowProbe.result).resolves.toMatchObject({ model: 'synthetic-slow' });
    await slowReturnStarted.promise;
    await flushMicrotasks();
    expect(slowCompletionState.settled).toBe(false);

    // Run a separate independent probe while slowProbe is still draining.
    const fastProbe = probeProviderCapabilitiesWithCompletion(fastAdapter, 'synthetic-fast');
    const fastReceipt = await fastProbe.result;
    await fastProbe.completion;

    expect(fastReceipt).toMatchObject({
      profile: 'ctr-provider-text-json/v1',
      provider: 'mock',
      model: 'synthetic-fast',
      usage: { inputTokens: 5, outputTokens: 3 },
    });
    expect(fastStream.stats.returnCalls).toBe(1);
    expect(slowCompletionState.settled).toBe(false);

    slowReturnCleanup.resolve();
    slowFirstGate.resolve();
    await slowSecondRegistered.promise;
    await flushMicrotasks();
    expect(slowCompletionState.settled).toBe(false);

    slowSecondCleanup.resolve();
    await slowProbe.completion;
    expect(slowCompletionState.settled).toBe(true);
    expect(slowCompletionState.status).toBe('fulfilled');
  });
});
