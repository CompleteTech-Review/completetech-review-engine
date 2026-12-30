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
const EVENT_BUDGET = 65_536;
const USAGE = { inputTokens: 1, outputTokens: 1 };
const TEXT: ProviderStreamEvent = { type: 'text_delta', text: 'ok' };
const DONE: ProviderStreamEvent = {
  type: 'completed',
  finishReason: 'stop',
  usage: USAGE,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function adapter(events: () => AsyncIterable<ProviderStreamEvent>): ProviderAdapter {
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
        usage: USAGE,
      };
    },
    stream: events,
  };
}

const run = {
  result: (provider: ProviderAdapter) => probeProviderCapabilities(provider, MODEL),
  completion: (provider: ProviderAdapter) => {
    const probe = probeProviderCapabilitiesWithCompletion(provider, MODEL);
    return probe;
  },
};

describe('provider capability probe stream progress', () => {
  it.each(Object.entries(run))(
    '%s rejects over-budget empty events without a receipt',
    async (entry, probe) => {
      const provider = adapter(async function* () {
        for (let index = 0; index < EVENT_BUDGET; index += 1) {
          yield { type: 'text_delta', text: '' };
        }
        yield TEXT;
        yield DONE;
      });
      const outcome = probe(provider);
      const result = 'result' in outcome ? outcome.result : outcome;
      await expect(result).rejects.toMatchObject({ kind: 'output_invalid' });
      if ('completion' in outcome) await outcome.completion;
    },
  );

  it.each(Object.entries(run))(
    '%s accepts the exact event budget and fragmented Unicode',
    async (_entry, probe) => {
      const provider = adapter(async function* () {
        for (let index = 0; index < EVENT_BUDGET - 3; index += 1) {
          yield { type: 'text_delta', text: '' };
        }
        yield { type: 'text_delta', text: 'hé' };
        yield { type: 'text_delta', text: ' 🌍' };
        yield DONE;
      });
      const outcome = probe(provider);
      const result = 'result' in outcome ? outcome.result : outcome;
      await expect(result).resolves.toMatchObject({ profile: 'ctr-provider-text-json/v1' });
      if ('completion' in outcome) await outcome.completion;
    },
  );

  it.each(Object.entries(run))(
    '%s waits for iterator cleanup after overflow',
    async (_entry, probe) => {
      const cleanup = deferred<void>();
      const cleanupStarted = deferred<void>();
      const provider = adapter(async function* () {
        try {
          for (let index = 0; index < EVENT_BUDGET; index += 1) {
            yield { type: 'text_delta', text: '' };
          }
          yield TEXT;
        } finally {
          cleanupStarted.resolve();
          await cleanup.promise;
        }
      });
      const outcome = probe(provider);
      const result = 'result' in outcome ? outcome.result : outcome;
      await expect(result).rejects.toBeInstanceOf(ProviderError);
      await cleanupStarted.promise;
      if ('completion' in outcome) {
        let finished = false;
        void outcome.completion.then(() => {
          finished = true;
        });
        await Promise.resolve();
        expect(finished).toBe(false);
        cleanup.resolve();
        await outcome.completion;
        expect(finished).toBe(true);
      } else cleanup.resolve();
    },
  );

  it('allows normal fragmented Unicode below the event budget', async () => {
    const provider = adapter(async function* () {
      yield { type: 'text_delta', text: 'hé' };
      yield { type: 'text_delta', text: ' 🌍' };
      yield DONE;
    });
    await expect(probeProviderCapabilities(provider, MODEL)).resolves.toMatchObject({
      profile: 'ctr-provider-text-json/v1',
    });
  });
});
