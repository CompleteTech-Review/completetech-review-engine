import { describe, expect, it, vi } from 'vitest';
import {
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderStreamEvent,
} from '@ctr/core';
import { probeProviderCapabilities } from '../src/probe.js';

const MODEL = 'owned-probe-model';
const TEXT = '{"verdict":"ok"}';

function adapter(
  overrides: {
    provider?: () => string;
    response?: () => ProviderResponse<{ verdict: string }>;
    stream?: () => AsyncIterable<ProviderStreamEvent>;
  } = {},
): ProviderAdapter {
  return {
    get provider() {
      return overrides.provider?.() ?? 'mock';
    },
    capabilities: { streaming: true, structuredOutput: true },
    async invoke<T>(request: ProviderRequest<T>, options?: ProviderCallOptions) {
      if (options?.signal?.aborted)
        throw new ProviderError({ provider: 'mock', kind: 'cancelled' });
      if (!request.structuredOutput?.name)
        throw new ProviderError({ provider: 'mock', kind: 'invalid_request' });
      return (overrides.response?.() ?? {
        provider: 'mock',
        model: MODEL,
        text: TEXT,
        output: { verdict: 'ok' },
        finishReason: 'stop',
        usage: { inputTokens: 2, outputTokens: 3 },
      }) as ProviderResponse<T>;
    },
    stream: () =>
      overrides.stream?.() ??
      (async function* () {
        yield { type: 'text_delta', text: 'ok' };
        yield {
          type: 'completed',
          finishReason: 'stop',
          usage: { inputTokens: 2, outputTokens: 3 },
        };
      })(),
  };
}

describe('capability probe invocation snapshot', () => {
  it('captures provider identity once for validation, calls, and the receipt', async () => {
    let reads = 0;
    const stream = vi.fn(async function* () {
      yield { type: 'text_delta', text: 'ok' } as const;
      yield {
        type: 'completed',
        finishReason: 'stop',
        usage: { inputTokens: 2, outputTokens: 3 },
      } as const;
    });
    const source = adapter({ provider: () => (++reads === 1 ? 'mock' : 'anthropic') });
    Object.defineProperty(source, 'stream', { value: stream });
    await expect(probeProviderCapabilities(source, MODEL)).resolves.toMatchObject({
      provider: 'mock',
    });
    expect(reads).toBe(1);
    expect(stream).toHaveBeenCalledOnce();
  });

  it('uses the exact checked text and output snapshot without rereading response getters', async () => {
    let textReads = 0;
    let outputReads = 0;
    const response = {
      provider: 'mock',
      model: MODEL,
      finishReason: 'stop',
      get text(): string {
        textReads += 1;
        return textReads === 1 ? TEXT : '{"verdict":"bad"}';
      },
      get output() {
        outputReads += 1;
        return outputReads === 1 ? { verdict: 'ok' } : { verdict: 'bad' };
      },
      usage: { inputTokens: 2, outputTokens: 3 },
    } as ProviderResponse<{ verdict: string }>;
    await expect(
      probeProviderCapabilities(adapter({ response: () => response }), MODEL),
    ).resolves.toMatchObject({ provider: 'mock' });
    expect(textReads).toBe(1);
    expect(outputReads).toBe(1);
  });

  it.each([
    [
      'inconsistent verdict',
      () => ({
        provider: 'mock',
        model: MODEL,
        text: TEXT,
        output: { verdict: 'bad' },
        finishReason: 'stop' as const,
        usage: { inputTokens: 2, outputTokens: 3 },
      }),
    ],
    [
      'oversized text',
      () => ({
        provider: 'mock',
        model: MODEL,
        text: 'x'.repeat(65_537),
        output: { verdict: 'ok' },
        finishReason: 'stop' as const,
        usage: { inputTokens: 2, outputTokens: 3 },
      }),
    ],
  ])('rejects %s before streaming with a sanitized error', async (_name, makeResponse) => {
    const stream = vi.fn();
    const source = adapter({ response: makeResponse });
    Object.defineProperty(source, 'stream', { value: stream });
    await expect(probeProviderCapabilities(source, MODEL)).rejects.toMatchObject({
      kind: 'output_invalid',
    });
    expect(stream).not.toHaveBeenCalled();
  });

  it('sanitizes response field read failures and never streams', async () => {
    const stream = vi.fn();
    const response = {
      provider: 'mock',
      model: MODEL,
      finishReason: 'stop',
      output: { verdict: 'ok' },
      usage: { inputTokens: 2, outputTokens: 3 },
      get text(): string {
        throw new Error('sensitive adapter detail');
      },
    } as ProviderResponse<{ verdict: string }>;
    const source = adapter({ response: () => response });
    Object.defineProperty(source, 'stream', { value: stream });
    const result = await probeProviderCapabilities(source, MODEL).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(ProviderError);
    expect(String(result)).not.toContain('sensitive adapter detail');
    expect(stream).not.toHaveBeenCalled();
  });

  it('keeps ordinary mock invocation successful and preserves unsupported tool status', async () => {
    await expect(probeProviderCapabilities(adapter(), MODEL)).resolves.toMatchObject({
      provider: 'mock',
      unsupported: ['tool_calls'],
      usage: { inputTokens: 4, outputTokens: 6 },
    });
  });
});
