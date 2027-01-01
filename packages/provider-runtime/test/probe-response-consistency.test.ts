import {
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderStreamEvent,
} from '@ctr/core';
import { describe, expect, it } from 'vitest';
import { probeProviderCapabilities } from '../src/probe.js';

const MODEL = 'synthetic-model';
const INITIAL_USAGE = { inputTokens: 2, outputTokens: 3 };
type MutableResponse = Omit<
  {
    -readonly [Key in keyof ProviderResponse<{ verdict: 'ok' }>]: ProviderResponse<{
      verdict: 'ok';
    }>[Key];
  },
  'output'
> & { output: { verdict: string } | undefined };

function adapter(
  invokeStructured: () => ProviderResponse<{ verdict: 'ok' }>,
  onStream: () => void = () => {},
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
      if (request.structuredOutput) return invokeStructured() as ProviderResponse<T>;
      throw new Error('unexpected plain invoke');
    },
    stream: async function* () {
      onStream();
      yield { type: 'text_delta', text: 'ok' };
      yield {
        type: 'completed',
        finishReason: 'stop',
        usage: { inputTokens: 1, outputTokens: 1 },
      } satisfies ProviderStreamEvent;
    },
  };
}

function response(
  fields: Partial<ProviderResponse<{ verdict: 'ok' }>> = {},
): ProviderResponse<{ verdict: 'ok' }> {
  return {
    provider: 'mock',
    model: MODEL,
    text: '{"verdict":"ok"}',
    output: { verdict: 'ok' },
    finishReason: 'stop',
    usage: INITIAL_USAGE,
    ...fields,
  };
}

describe('provider capability probe invocation response consistency', () => {
  it('captures each response field once before adapter mutation and counts captured usage', async () => {
    const shared = response() as MutableResponse;
    const reads = { provider: 0, model: 0, finishReason: 0, text: 0, output: 0, usage: 0 };
    const inconsistent = Object.defineProperties(
      {},
      {
        provider: { get: () => (reads.provider++, shared.provider) },
        model: { get: () => (reads.model++, shared.model) },
        finishReason: { get: () => (reads.finishReason++, shared.finishReason) },
        text: {
          get: () => {
            reads.text += 1;
            if (reads.text > 1) return 'x'.repeat(65_537);
            queueMicrotask(() => {
              shared.output = { verdict: 'wrong' };
              shared.usage = { inputTokens: 40, outputTokens: 50 };
            });
            return shared.text;
          },
        },
        output: { get: () => (reads.output++, shared.output) },
        usage: { get: () => (reads.usage++, shared.usage) },
      },
    ) as ProviderResponse<{ verdict: 'ok' }>;
    const provider = adapter(
      () => inconsistent,
      () => {
        // A later adapter operation reuses and mutates the delivered response object.
        shared.usage = { inputTokens: 90, outputTokens: 90 };
      },
    );

    await expect(probeProviderCapabilities(provider, MODEL)).resolves.toMatchObject({
      usage: { inputTokens: 3, outputTokens: 4 },
    });
    expect(reads).toEqual({ provider: 1, model: 1, finishReason: 1, text: 1, output: 1, usage: 1 });
  });

  it('rejects inconsistent structured output without issuing a successful receipt', async () => {
    let textReads = 0;
    const unstable = {
      provider: 'mock',
      model: MODEL,
      get text() {
        textReads += 1;
        return '{"verdict":"ok"}';
      },
      output: { verdict: 'mismatch' },
      finishReason: 'stop',
      usage: INITIAL_USAGE,
    } as unknown as ProviderResponse<{ verdict: 'ok' }>;

    await expect(
      probeProviderCapabilities(
        adapter(() => unstable),
        MODEL,
      ),
    ).rejects.toMatchObject({
      kind: 'output_invalid',
    });
    expect(textReads).toBe(1);
  });
});
