import {
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderStreamEvent,
} from '@ctr/core';
import { describe, expect, it } from 'vitest';
import {
  probeProviderCapabilities,
  probeProviderCapabilitiesWithCompletion,
} from '../src/probe.js';

const MODEL = 'synthetic-model';
const BYTE_BUDGET = 65_536;
const EVENT_BUDGET = 65_536;
const INVOKE_USAGE = { inputTokens: 2, outputTokens: 3 };
const STREAM_USAGE = { inputTokens: 5, outputTokens: 7 };
const TOTAL_USAGE = { inputTokens: 7, outputTokens: 10 };
const DONE: ProviderStreamEvent = {
  type: 'completed',
  finishReason: 'stop',
  usage: STREAM_USAGE,
};

// 32,768 UTF-8 bytes (4 bytes * 8,192; 16,384 UTF-16 code units).
const MULTIBYTE_HALF_A = '🌍'.repeat(8_192);
// 32,768 UTF-8 bytes (3 bytes * 10,922 + 2 bytes; 10,923 UTF-16 code units).
const MULTIBYTE_HALF_B = `${'€'.repeat(10_922)}é`;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

interface OwnedStream {
  readonly iterable: AsyncIterable<ProviderStreamEvent>;
  readonly closedPromise: Promise<void>;
  getNextCalls(): number;
  getReturnCalls(): number;
  isClosed(): boolean;
}

function createOwnedStream(
  eventAt: (index: number) => ProviderStreamEvent | undefined,
  onReturn?: () => Promise<void> | void,
): OwnedStream {
  let index = 0;
  let nextCalls = 0;
  let returnCalls = 0;
  let closed = false;
  const closedGate = deferred<void>();

  const iterator: AsyncIterator<ProviderStreamEvent> = {
    async next() {
      nextCalls += 1;
      if (closed) return { done: true, value: undefined };
      const value = eventAt(index);
      index += 1;
      if (value === undefined) return { done: true, value: undefined };
      return { done: false, value };
    },
    async return() {
      returnCalls += 1;
      try {
        await onReturn?.();
      } finally {
        closed = true;
        closedGate.resolve();
      }
      return { done: true, value: undefined };
    },
  };

  return {
    iterable: {
      [Symbol.asyncIterator]: () => iterator,
    },
    closedPromise: closedGate.promise,
    getNextCalls: () => nextCalls,
    getReturnCalls: () => returnCalls,
    isClosed: () => closed,
  };
}

function createMockAdapter(stream: () => AsyncIterable<ProviderStreamEvent>): ProviderAdapter {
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
      const text = request.structuredOutput ? '{"verdict":"ok"}' : 'ok';
      return {
        provider: 'mock',
        model: request.model,
        text,
        output: request.structuredOutput ? ({ verdict: 'ok' } as T) : undefined,
        finishReason: 'stop',
        usage: INVOKE_USAGE,
      };
    },
    stream,
  };
}

const entryPoints = [
  [
    'probeProviderCapabilities',
    (provider: ProviderAdapter) => ({
      result: probeProviderCapabilities(provider, MODEL),
      completion: undefined as Promise<void> | undefined,
    }),
  ],
  [
    'probeProviderCapabilitiesWithCompletion',
    (provider: ProviderAdapter) => probeProviderCapabilitiesWithCompletion(provider, MODEL),
  ],
] as const;

describe('provider capability probe stream byte and event boundaries', () => {
  it.each(entryPoints)(
    '%s accepts multibyte text at exact UTF-8 byte ceiling under the event limit',
    async (_name, runProbe) => {
      expect(Buffer.byteLength(MULTIBYTE_HALF_A, 'utf8')).toBe(32_768);
      expect(Buffer.byteLength(MULTIBYTE_HALF_B, 'utf8')).toBe(32_768);
      expect(Buffer.byteLength(MULTIBYTE_HALF_A + MULTIBYTE_HALF_B, 'utf8')).toBe(BYTE_BUDGET);
      expect((MULTIBYTE_HALF_A + MULTIBYTE_HALF_B).length).toBeLessThan(BYTE_BUDGET);

      const events: ProviderStreamEvent[] = [
        { type: 'text_delta', text: MULTIBYTE_HALF_A },
        { type: 'text_delta', text: MULTIBYTE_HALF_B },
        DONE,
      ];
      const owned = createOwnedStream((index) => events[index]);
      const outcome = runProbe(createMockAdapter(() => owned.iterable));

      await expect(outcome.result).resolves.toMatchObject({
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
        usage: TOTAL_USAGE,
      });
      await outcome.completion;
      expect(owned.getNextCalls()).toBe(events.length + 1);
      expect(owned.getReturnCalls()).toBe(1);
      expect(owned.isClosed()).toBe(true);
    },
  );

  it.each(entryPoints)(
    '%s rejects one byte over the UTF-8 ceiling while under the event limit',
    async (_name, runProbe) => {
      const events: ProviderStreamEvent[] = [
        { type: 'text_delta', text: MULTIBYTE_HALF_A },
        { type: 'text_delta', text: MULTIBYTE_HALF_B },
        { type: 'text_delta', text: 'a' },
        DONE,
      ];
      const owned = createOwnedStream((index) => events[index]);
      const outcome = runProbe(createMockAdapter(() => owned.iterable));

      await expect(outcome.result).rejects.toMatchObject({
        provider: 'mock',
        kind: 'output_invalid',
      });
      await outcome.completion;
      expect(owned.getNextCalls()).toBe(3);
      expect(owned.getReturnCalls()).toBe(1);
      expect(owned.isClosed()).toBe(true);
    },
  );

  it.each(entryPoints)(
    '%s accepts empty deltas reaching the exact event limit including completion',
    async (_name, runProbe) => {
      const owned = createOwnedStream((index) => {
        if (index < EVENT_BUDGET - 2) return { type: 'text_delta', text: '' };
        if (index === EVENT_BUDGET - 2) return { type: 'text_delta', text: 'é' };
        if (index === EVENT_BUDGET - 1) return DONE;
        return undefined;
      });
      const outcome = runProbe(createMockAdapter(() => owned.iterable));

      await expect(outcome.result).resolves.toMatchObject({
        profile: 'ctr-provider-text-json/v1',
        evidence: 'adapter-invocation',
        provider: 'mock',
        model: MODEL,
        unsupported: ['tool_calls'],
        usage: TOTAL_USAGE,
      });
      await outcome.completion;
      expect(owned.getNextCalls()).toBe(EVENT_BUDGET + 1);
      expect(owned.getReturnCalls()).toBe(1);
      expect(owned.isClosed()).toBe(true);
    },
  );

  it.each(entryPoints)(
    '%s rejects when the completion event exceeds the event limit under the byte ceiling',
    async (_name, runProbe) => {
      const owned = createOwnedStream((index) => {
        if (index < EVENT_BUDGET - 1) return { type: 'text_delta', text: '' };
        if (index === EVENT_BUDGET - 1) return { type: 'text_delta', text: 'é' };
        if (index === EVENT_BUDGET) return DONE;
        return undefined;
      });
      const outcome = runProbe(createMockAdapter(() => owned.iterable));

      await expect(outcome.result).rejects.toMatchObject({
        provider: 'mock',
        kind: 'output_invalid',
      });
      await outcome.completion;
      expect(owned.getNextCalls()).toBe(EVENT_BUDGET + 1);
      expect(owned.getReturnCalls()).toBe(1);
      expect(owned.isClosed()).toBe(true);
    },
  );

  it.each(entryPoints)(
    '%s runs deferred iterator cleanup after UTF-8 byte overflow',
    async (_name, runProbe) => {
      const cleanupGate = deferred<void>();
      const cleanupStarted = deferred<void>();
      const events: ProviderStreamEvent[] = [
        { type: 'text_delta', text: MULTIBYTE_HALF_A },
        { type: 'text_delta', text: MULTIBYTE_HALF_B },
        { type: 'text_delta', text: 'a' },
        DONE,
      ];
      const owned = createOwnedStream(
        (index) => events[index],
        async () => {
          cleanupStarted.resolve();
          await cleanupGate.promise;
        },
      );
      const outcome = runProbe(createMockAdapter(() => owned.iterable));

      await expect(outcome.result).rejects.toBeInstanceOf(ProviderError);
      await cleanupStarted.promise;
      expect(owned.getReturnCalls()).toBe(1);
      expect(owned.isClosed()).toBe(false);

      if (outcome.completion) {
        let finished = false;
        void outcome.completion.then(() => {
          finished = true;
        });
        await Promise.resolve();
        expect(finished).toBe(false);
        cleanupGate.resolve();
        await outcome.completion;
        expect(finished).toBe(true);
      } else {
        cleanupGate.resolve();
      }

      await owned.closedPromise;
      expect(owned.isClosed()).toBe(true);
    },
  );

  it('waits for deferred iterator cleanup after event overflow before settling completion', async () => {
    const cleanupGate = deferred<void>();
    const cleanupStarted = deferred<void>();
    const owned = createOwnedStream(
      (index) => {
        if (index < EVENT_BUDGET - 1) return { type: 'text_delta', text: '' };
        if (index === EVENT_BUDGET - 1) return { type: 'text_delta', text: 'é' };
        if (index === EVENT_BUDGET) return DONE;
        return undefined;
      },
      async () => {
        cleanupStarted.resolve();
        await cleanupGate.promise;
      },
    );
    const outcome = probeProviderCapabilitiesWithCompletion(
      createMockAdapter(() => owned.iterable),
      MODEL,
    );

    await expect(outcome.result).rejects.toMatchObject({
      provider: 'mock',
      kind: 'output_invalid',
    });
    await cleanupStarted.promise;
    expect(owned.getReturnCalls()).toBe(1);
    expect(owned.isClosed()).toBe(false);

    let finished = false;
    void outcome.completion.then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);

    cleanupGate.resolve();
    await outcome.completion;
    expect(finished).toBe(true);
    expect(owned.isClosed()).toBe(true);
  });
});
