import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  ProviderError,
  type ProviderErrorKind,
  type ProviderMessage,
  type ProviderRequest,
  type ProviderStreamEvent,
} from '@ctr/core';
import { MockProviderAdapter, type MockProviderFixture } from '../src/index.js';

const verdictSchema = z.object({ decision: z.enum(['approve', 'block']), score: z.number() });

const request: ProviderRequest<unknown> = {
  model: 'review-small',
  messages: [
    { role: 'system', content: 'You review diffs.' },
    { role: 'user', content: 'Is this change safe?' },
  ],
};

const SUCCESS: MockProviderFixture = {
  outcome: 'success',
  text: 'abcdefgh',
  usage: { inputTokens: 2, outputTokens: 2 },
};

function adapter(fixture: MockProviderFixture, chunkSize?: number): MockProviderAdapter {
  return new MockProviderAdapter({
    ...(chunkSize === undefined ? {} : { chunkSize }),
    respond: () => fixture,
  });
}

async function collect(
  events: AsyncIterable<ProviderStreamEvent>,
): Promise<{ events: ProviderStreamEvent[]; error: unknown }> {
  const collected: ProviderStreamEvent[] = [];
  try {
    for await (const event of events) collected.push(event);
  } catch (error) {
    return { events: collected, error };
  }
  return { events: collected, error: undefined };
}

async function kindOf(promise: Promise<unknown>): Promise<ProviderErrorKind | 'no-error'> {
  try {
    await promise;
  } catch (error) {
    return error instanceof ProviderError ? error.kind : 'no-error';
  }
  return 'no-error';
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MockProviderAdapter invocation', () => {
  it('returns text, usage, model and provider for a plain invocation', async () => {
    const provider = adapter({
      outcome: 'success',
      text: 'No blocking issues.',
      usage: { inputTokens: 12, outputTokens: 4 },
    });

    const response = await provider.invoke(request);

    expect(response).toEqual({
      provider: 'mock',
      model: 'review-small',
      text: 'No blocking issues.',
      output: undefined,
      finishReason: 'stop',
      usage: { inputTokens: 12, outputTokens: 4 },
    });
  });

  it('parses and validates structured output against the requested schema', async () => {
    const provider = adapter({
      outcome: 'success',
      text: '{"decision":"block","score":0.8}',
      usage: { inputTokens: 20, outputTokens: 9 },
      finishReason: 'length',
    });

    const response = await provider.invoke({
      ...request,
      structuredOutput: { name: 'verdict', schema: verdictSchema },
    });

    expect(response.output).toEqual({ decision: 'block', score: 0.8 });
    expect(response.finishReason).toBe('length');
  });

  it('reports output_invalid when the model text does not match the schema', async () => {
    const provider = adapter({
      outcome: 'success',
      text: 'Looks fine to me.',
      usage: { inputTokens: 5, outputTokens: 5 },
    });

    expect(
      await kindOf(
        provider.invoke({
          ...request,
          structuredOutput: { name: 'verdict', schema: verdictSchema },
        }),
      ),
    ).toBe('output_invalid');
  });

  it('rejects a schema with a transform without echoing the model text', async () => {
    const secret = 'SENTINEL-MODEL-TEXT';
    const provider = adapter({
      outcome: 'success',
      text: `"${secret}"`,
      usage: { inputTokens: 5, outputTokens: 5 },
    });
    const throwing = z.string().transform((value) => {
      throw new Error(`rejected ${value}`);
    });

    const error = await provider
      .invoke({ ...request, structuredOutput: { name: 'value', schema: throwing } })
      .catch((caught: unknown) => caught);

    expect((error as ProviderError).kind).toBe('invalid_request');
    expect(JSON.stringify(error)).not.toContain(secret);
  });

  it('accepts an object schema parsed before invocation', async () => {
    const schema = z.object({ value: z.string() });
    schema.parse({ value: 'x' });
    const provider = adapter({
      outcome: 'success',
      text: '{"value":"x"}',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    await expect(
      provider.invoke({ ...request, structuredOutput: { name: 'value', schema } }),
    ).resolves.toMatchObject({ output: { value: 'x' } });
  });

  it('rejects unsupported schema before consulting the fixture', async () => {
    const respond = vi.fn(() => {
      throw new Error('fixture should not run');
    });
    const callback = vi.fn(() => true);
    const provider = new MockProviderAdapter({ respond });
    const error = await provider
      .invoke({
        ...request,
        structuredOutput: { name: 'value', schema: z.string().refine(callback) },
      })
      .catch((caught: unknown) => caught);
    expect((error as ProviderError).kind).toBe('invalid_request');
    expect(respond).not.toHaveBeenCalled();
    expect(callback).not.toHaveBeenCalled();
  });

  it('rejects structured output when the adapter does not advertise it', async () => {
    const respond = vi.fn<() => MockProviderFixture>(() => ({
      outcome: 'success',
      text: '{}',
      usage: { inputTokens: 1, outputTokens: 1 },
    }));
    const provider = new MockProviderAdapter({
      capabilities: { structuredOutput: false },
      respond,
    });

    expect(
      await kindOf(
        provider.invoke({
          ...request,
          structuredOutput: { name: 'verdict', schema: verdictSchema },
        }),
      ),
    ).toBe('invalid_request');
    expect(respond).not.toHaveBeenCalled();
  });

  it('normalizes a raw provider error and keeps the message free of raw text', async () => {
    const provider = adapter({
      outcome: 'error',
      rawError: { status: 429, message: 'quota for account SENTINEL-ACCOUNT-VALUE' },
    });

    try {
      await provider.invoke(request);
      expect.unreachable('expected a rate-limit error');
    } catch (error) {
      expect(error).toBeInstanceOf(ProviderError);
      const normalized = error as ProviderError;
      expect(normalized.kind).toBe('rate_limited');
      expect(normalized.retryable).toBe(true);
      expect(normalized.statusCode).toBe(429);
      expect(normalized.message).not.toContain('SENTINEL-ACCOUNT-VALUE');
    }
  });

  it('normalizes a transport failure carried on a cause chain', async () => {
    const transport = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const provider = adapter({
      outcome: 'error',
      rawError: new TypeError('fetch failed', { cause: transport }),
    });

    expect(await kindOf(provider.invoke(request))).toBe('unavailable');
  });

  it('normalizes an exception thrown by the respond function', async () => {
    const provider = new MockProviderAdapter({
      respond: () => {
        throw { code: 'ECONNRESET' };
      },
    });

    expect(await kindOf(provider.invoke(request))).toBe('unavailable');
  });

  it('refuses to start when the caller has already aborted', async () => {
    const respond = vi.fn<() => MockProviderFixture>(() => SUCCESS);
    const provider = new MockProviderAdapter({ respond });
    const controller = new AbortController();
    controller.abort();

    expect(await kindOf(provider.invoke(request, { signal: controller.signal }))).toBe('cancelled');
    expect(respond).not.toHaveBeenCalled();
  });

  it('rejects an invalid request before consulting the fixture', async () => {
    const respond = vi.fn<() => MockProviderFixture>(() => SUCCESS);
    const provider = new MockProviderAdapter({ respond });

    expect(await kindOf(provider.invoke({ ...request, messages: [] }))).toBe('invalid_request');
    expect(respond).not.toHaveBeenCalled();
  });

  it('rejects a model alias with surrounding whitespace before consulting the fixture', async () => {
    const respond = vi.fn<() => MockProviderFixture>(() => SUCCESS);
    const provider = new MockProviderAdapter({ respond });

    expect(await kindOf(provider.invoke({ ...request, model: ' review-small' }))).toBe(
      'invalid_request',
    );
    expect(respond).not.toHaveBeenCalled();
  });

  it('accepts readonly message arrays without copying them', async () => {
    const messages: readonly ProviderMessage[] = [{ role: 'user', content: 'Frozen input.' }];
    const readonlyRequest: ProviderRequest<unknown> = { model: 'review-small', messages };
    const response = await adapter(SUCCESS).invoke(readonlyRequest);
    expect(response.text).toBe('abcdefgh');
  });

  it('throws a TypeError, not a ProviderError, for a malformed fixture usage', async () => {
    const provider = adapter({
      outcome: 'success',
      text: 'x',
      usage: { inputTokens: -5, outputTokens: 1.5 },
    });

    const error = await provider.invoke(request).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it('is deterministic: the same request yields the same response', async () => {
    const provider = adapter({
      outcome: 'success',
      text: 'stable',
      usage: { inputTokens: 3, outputTokens: 1 },
    });

    expect(await provider.invoke(request)).toEqual(await provider.invoke(request));
  });

  it('constructs a mock with the default provider name and both capabilities enabled', () => {
    const provider = adapter({
      outcome: 'success',
      text: '',
      usage: { inputTokens: 0, outputTokens: 0 },
    });
    expect(provider.provider).toBe('mock');
    expect(provider.capabilities).toEqual({ streaming: true, structuredOutput: true });
  });

  it('rejects a non-positive chunk size at construction', () => {
    expect(
      () =>
        new MockProviderAdapter({
          chunkSize: 0,
          respond: () => ({ outcome: 'error', rawError: null }),
        }),
    ).toThrow(RangeError);
  });

  it('rejects an async schema without an unhandled rejection', async () => {
    const secret = 'SENTINEL-MOCK-ASYNC-OUTPUT';
    const provider = adapter({
      outcome: 'success',
      text: `"${secret}"`,
      usage: { inputTokens: 5, outputTokens: 5 },
    });
    const rejecting = z.string().refine(async (value) => {
      await Promise.resolve();
      throw new Error(`rejected ${value}`);
    });

    const error = await provider
      .invoke({ ...request, structuredOutput: { name: 'value', schema: rejecting } })
      .catch((caught: unknown) => caught);

    expect((error as ProviderError).kind).toBe('invalid_request');
    expect(JSON.stringify(error)).not.toContain(secret);
  });

  it('throws a TypeError for a fixture whose text is not a string', async () => {
    const provider = new MockProviderAdapter({
      respond: () =>
        ({
          outcome: 'success',
          text: 42,
          usage: { inputTokens: 1, outputTokens: 1 },
        }) as unknown as MockProviderFixture,
    });

    const error = await provider.invoke(request).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it('throws a TypeError for a fixture with an unknown finish reason', async () => {
    const provider = adapter({
      outcome: 'success',
      text: 'x',
      usage: { inputTokens: 1, outputTokens: 1 },
      finishReason: 'content_filter' as 'stop',
    });

    const error = await provider.invoke(request).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(ProviderError);
  });
});

describe('MockProviderAdapter streaming', () => {
  it('yields deterministic deltas that concatenate to the full text, then completes', async () => {
    const provider = adapter(
      { outcome: 'success', text: 'abcdefghij', usage: { inputTokens: 7, outputTokens: 10 } },
      4,
    );

    const { events, error } = await collect(provider.stream(request));

    expect(error).toBeUndefined();
    expect(events).toEqual([
      { type: 'text_delta', text: 'abcd' },
      { type: 'text_delta', text: 'efgh' },
      { type: 'text_delta', text: 'ij' },
      { type: 'completed', finishReason: 'stop', usage: { inputTokens: 7, outputTokens: 10 } },
    ]);
    expect(events.map((event) => (event.type === 'text_delta' ? event.text : '')).join('')).toBe(
      'abcdefghij',
    );
  });

  it('splits on code points, so a surrogate pair is never divided', async () => {
    const provider = adapter(
      { outcome: 'success', text: 'a😀b', usage: { inputTokens: 1, outputTokens: 1 } },
      2,
    );

    const { events } = await collect(provider.stream(request));

    expect(events[0]).toEqual({ type: 'text_delta', text: 'a😀' });
    expect(events[1]).toEqual({ type: 'text_delta', text: 'b' });
  });

  it('completes with no deltas for an empty response', async () => {
    const provider = adapter({
      outcome: 'success',
      text: '',
      usage: { inputTokens: 0, outputTokens: 0 },
    });

    const { events, error } = await collect(provider.stream(request));

    expect(error).toBeUndefined();
    expect(events).toEqual([
      { type: 'completed', finishReason: 'stop', usage: { inputTokens: 0, outputTokens: 0 } },
    ]);
  });

  it('fails mid-stream after the scripted deltas and emits no completed event', async () => {
    const provider = adapter(
      {
        ...SUCCESS,
        streamFailure: { afterChunks: 1, rawError: { status: 503 } },
      },
      4,
    );

    const { events, error } = await collect(provider.stream(request));

    expect(events).toEqual([{ type: 'text_delta', text: 'abcd' }]);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('unavailable');
    expect((error as ProviderError).retryable).toBe(true);
  });

  it('fails before the first delta when afterChunks is 0', async () => {
    const provider = adapter(
      { ...SUCCESS, streamFailure: { afterChunks: 0, rawError: { status: 503 } } },
      4,
    );

    const { events, error } = await collect(provider.stream(request));

    expect(events).toEqual([]);
    expect((error as ProviderError).kind).toBe('unavailable');
  });

  it('fails after every delta and before completed when afterChunks equals the delta count', async () => {
    const provider = adapter(
      { ...SUCCESS, streamFailure: { afterChunks: 2, rawError: { status: 503 } } },
      4,
    );

    const { events, error } = await collect(provider.stream(request));

    expect(events).toEqual([
      { type: 'text_delta', text: 'abcd' },
      { type: 'text_delta', text: 'efgh' },
    ]);
    expect((error as ProviderError).kind).toBe('unavailable');
  });

  it.each([
    ['a negative count', -1],
    ['a fractional count', 1.5],
    ['a count past the delta total', 99],
  ])('throws a RangeError for streamFailure.afterChunks with %s', async (_label, afterChunks) => {
    const provider = adapter(
      { ...SUCCESS, streamFailure: { afterChunks, rawError: { status: 503 } } },
      4,
    );

    const { events, error } = await collect(provider.stream(request));

    expect(events).toEqual([]);
    expect(error).toBeInstanceOf(RangeError);
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it('normalizes an error-outcome fixture before any delta is yielded', async () => {
    const provider = adapter({ outcome: 'error', rawError: { status: 401 } });

    const { events, error } = await collect(provider.stream(request));

    expect(events).toEqual([]);
    expect((error as ProviderError).kind).toBe('authentication');
  });

  it('throws a TypeError, not a ProviderError, for a malformed fixture usage', async () => {
    const provider = adapter({
      outcome: 'success',
      text: 'x',
      usage: { inputTokens: 1, outputTokens: -1 },
    });

    const { events, error } = await collect(provider.stream(request));

    expect(events).toEqual([]);
    expect(error).toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it('stops with cancelled when the caller aborts between deltas', async () => {
    const provider = adapter(
      { outcome: 'success', text: 'abcdefgh', usage: { inputTokens: 1, outputTokens: 1 } },
      4,
    );
    const controller = new AbortController();
    const received: ProviderStreamEvent[] = [];

    let thrown: unknown;
    try {
      for await (const event of provider.stream(request, { signal: controller.signal })) {
        received.push(event);
        controller.abort();
      }
    } catch (error) {
      thrown = error;
    }

    expect(received).toEqual([{ type: 'text_delta', text: 'abcd' }]);
    expect((thrown as ProviderError).kind).toBe('cancelled');
  });

  it('applies the same request validation as invocation', async () => {
    const provider = adapter({
      outcome: 'success',
      text: 'x',
      usage: { inputTokens: 1, outputTokens: 1 },
    });

    const { events, error } = await collect(provider.stream({ ...request, model: '' }));

    expect(events).toEqual([]);
    expect((error as ProviderError).kind).toBe('invalid_request');
  });

  it('rejects every stream when the adapter does not stream, before consulting the fixture', async () => {
    const respond = vi.fn<() => MockProviderFixture>(() => SUCCESS);
    const provider = new MockProviderAdapter({ capabilities: { streaming: false }, respond });

    const { events, error } = await collect(provider.stream(request));

    expect(events).toEqual([]);
    expect((error as ProviderError).kind).toBe('invalid_request');
    expect(respond).not.toHaveBeenCalled();
  });

  it('rejects a runtime structuredOutput field on stream before consulting the fixture', async () => {
    const respond = vi.fn<() => MockProviderFixture>(() => SUCCESS);
    const provider = new MockProviderAdapter({ respond });
    const withStructured: ProviderRequest<unknown> = {
      ...request,
      structuredOutput: { name: 'verdict', schema: verdictSchema },
    };

    const { events, error } = await collect(provider.stream(withStructured));

    expect(events).toEqual([]);
    expect((error as ProviderError).kind).toBe('invalid_request');
    expect(respond).not.toHaveBeenCalled();
  });
});

describe('MockProviderAdapter isolation', () => {
  it('never calls the network', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const provider = adapter({
      outcome: 'success',
      text: 'offline',
      usage: { inputTokens: 1, outputTokens: 1 },
    });

    await provider.invoke(request);
    await collect(provider.stream(request));

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
