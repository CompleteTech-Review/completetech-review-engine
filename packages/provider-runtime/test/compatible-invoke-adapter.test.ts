import { ProviderError, type ProviderRequest } from '@ctr/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { CompatibleInvokeAdapter } from '../src/compatible-invoke-adapter.js';
import {
  defineOpenAICompatibleProfile,
  type OpenAICompatibleProfile,
  type OpenAICompatibleProfileInput,
} from '../src/openai-compatible-codec.js';

const encoder = new TextEncoder();
const LEAK = 'synthetic-transport-secret-sk-example';
const MAX_RESPONSE_BYTES = 1024 * 1024;
const FAMILIES = ['vllm', 'sglang', 'ollama', 'llama.cpp', 'openrouter'] as const;

const baseProfile: OpenAICompatibleProfileInput = {
  family: 'vllm',
  model: 'synthetic-model',
  responseModel: 'synthetic-model',
  outputTokenField: 'max_tokens',
  structuredOutput: 'none',
};

const makeProfile = (overrides: Partial<OpenAICompatibleProfileInput> = {}) =>
  defineOpenAICompatibleProfile({ ...baseProfile, ...overrides });

const makeRequest = (overrides: Partial<ProviderRequest> = {}): ProviderRequest => ({
  model: 'synthetic-model',
  messages: [{ role: 'user', content: 'synthetic prompt' }],
  maxOutputTokens: 16,
  ...overrides,
});

const makeResponse = (overrides: Record<string, unknown> = {}) => ({
  id: 'synthetic-completion',
  object: 'chat.completion',
  created: 1,
  model: 'synthetic-model',
  choices: [
    { index: 0, message: { role: 'assistant', content: 'Answer 世界' }, finish_reason: 'stop' },
  ],
  usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
  ...overrides,
});

const jsonBytes = (value: unknown): Uint8Array => encoder.encode(JSON.stringify(value));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function expectSanitized(error: unknown, kind: string, statusCode?: number) {
  expect(error).toBeInstanceOf(ProviderError);
  expect(error).toMatchObject({
    provider: 'openai-compatible',
    kind,
    ...(statusCode === undefined ? {} : { statusCode }),
  });
  expect((error as Error).message).toBe(`openai-compatible call failed: ${kind}`);
  expect(JSON.stringify(error)).not.toContain(LEAK);
  expect((error as Error).stack).not.toContain(LEAK);
  expect(error).not.toHaveProperty('cause');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CompatibleInvokeAdapter', () => {
  it('derives frozen capabilities from factory-created profiles', () => {
    const plain = new CompatibleInvokeAdapter({
      profile: makeProfile({ structuredOutput: 'none' }),
      exchange: async () => jsonBytes(makeResponse()),
    });
    expect(plain.provider).toBe('openai-compatible');
    expect(Object.isFrozen(plain.capabilities)).toBe(true);
    expect(plain.capabilities).toEqual({ streaming: false, structuredOutput: false });

    const jsonObject = new CompatibleInvokeAdapter({
      profile: makeProfile({ structuredOutput: 'json_object' }),
      exchange: async () => jsonBytes(makeResponse()),
    });
    expect(jsonObject.capabilities).toEqual({ streaming: false, structuredOutput: true });

    const jsonSchema = new CompatibleInvokeAdapter({
      profile: makeProfile({ structuredOutput: 'json_schema' }),
      exchange: async () => jsonBytes(makeResponse()),
    });
    expect(jsonSchema.capabilities).toEqual({ streaming: false, structuredOutput: true });
  });

  it('rejects forged profiles, extra options, getters and invalid timeout values', () => {
    const forged: OpenAICompatibleProfile = Object.freeze({
      ...baseProfile,
      profile: 'openai-compatible-text/v1' as const,
      capabilities: Object.freeze({
        streaming: false as const,
        toolCalls: false as const,
        structuredOutput: false,
      }),
    });
    expect(
      () =>
        new CompatibleInvokeAdapter({
          profile: forged,
          exchange: async () => jsonBytes(makeResponse()),
        }),
    ).toThrow('openai-compatible call failed: invalid_request');

    const withExtra = {
      profile: makeProfile(),
      exchange: async () => jsonBytes(makeResponse()),
      baseUrl: 'https://example.invalid',
    };
    expect(
      () =>
        new CompatibleInvokeAdapter(
          withExtra as unknown as ConstructorParameters<typeof CompatibleInvokeAdapter>[0],
        ),
    ).toThrow('openai-compatible call failed: invalid_request');

    const withGetter = {};
    Object.defineProperty(withGetter, 'profile', { get: () => makeProfile(), enumerable: true });
    Object.defineProperty(withGetter, 'exchange', {
      value: async () => jsonBytes(makeResponse()),
      enumerable: true,
    });
    expect(
      () =>
        new CompatibleInvokeAdapter(
          withGetter as ConstructorParameters<typeof CompatibleInvokeAdapter>[0],
        ),
    ).toThrow('openai-compatible call failed: invalid_request');

    expect(
      () =>
        new CompatibleInvokeAdapter({
          profile: makeProfile(),
          exchange: 'not-a-function' as unknown as () => Promise<Uint8Array>,
        }),
    ).toThrow('openai-compatible call failed: invalid_request');

    for (const timeoutMs of [0, 99, 30_001, 1.5, Number.NaN]) {
      expect(
        () =>
          new CompatibleInvokeAdapter({
            profile: makeProfile(),
            exchange: async () => jsonBytes(makeResponse()),
            timeoutMs,
          }),
      ).toThrow('openai-compatible call failed: invalid_request');
    }
  });

  it.each(
    FAMILIES.flatMap((family) =>
      (['max_tokens', 'max_completion_tokens'] as const).map((outputTokenField) => ({
        family,
        outputTokenField,
      })),
    ),
  )(
    'invokes with $outputTokenField and explicit response alias for $family',
    async ({ family, outputTokenField }) => {
      const alias = `${family}-served-alias`;
      const seenBodies: string[] = [];
      const adapter = new CompatibleInvokeAdapter({
        profile: makeProfile({ family, outputTokenField, responseModel: alias }),
        exchange: async (body) => {
          seenBodies.push(body);
          return jsonBytes(makeResponse({ model: alias }));
        },
      });

      const result = await adapter.invoke(makeRequest({ maxOutputTokens: 32 }));
      expect(seenBodies).toHaveLength(1);
      const parsedBody = JSON.parse(seenBodies[0]!) as Record<string, unknown>;
      expect(parsedBody[outputTokenField]).toBe(32);
      const otherField = outputTokenField === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens';
      expect(parsedBody).not.toHaveProperty(otherField);
      expect(result).toEqual({
        provider: 'openai-compatible',
        model: 'synthetic-model',
        text: 'Answer 世界',
        output: undefined,
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 3 },
      });
    },
  );

  it('rejects a response model that does not match the declared alias', async () => {
    const adapter = new CompatibleInvokeAdapter({
      profile: makeProfile({ responseModel: 'expected-alias' }),
      exchange: async () => jsonBytes(makeResponse({ model: 'wrong-alias' })),
    });
    await expect(adapter.invoke(makeRequest())).rejects.toMatchObject({
      provider: 'openai-compatible',
      kind: 'output_invalid',
    });
  });

  it('preserves request-specific decoding across concurrent structured invocations', async () => {
    const schemaA = z.object({ kind: z.literal('a'), count: z.number() });
    const schemaB = z.object({ kind: z.literal('b'), flag: z.boolean() });
    const gateA = deferred<Uint8Array>();
    const gateB = deferred<Uint8Array>();
    let calls = 0;

    const adapter = new CompatibleInvokeAdapter({
      profile: makeProfile({ structuredOutput: 'json_schema' }),
      exchange: async (body) => {
        calls += 1;
        const parsed = JSON.parse(body) as {
          response_format?: { json_schema?: { name?: string } };
        };
        return parsed.response_format?.json_schema?.name === 'schema_a'
          ? gateA.promise
          : gateB.promise;
      },
    });

    const callA = adapter.invoke({
      ...makeRequest({ maxOutputTokens: 12 }),
      structuredOutput: { name: 'schema_a', schema: schemaA },
    });
    const callB = adapter.invoke({
      ...makeRequest({ maxOutputTokens: 20 }),
      structuredOutput: { name: 'schema_b', schema: schemaB },
    });

    // Resolve out of order to verify each call retains its own decoder.
    gateB.resolve(
      jsonBytes(
        makeResponse({
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: JSON.stringify({ kind: 'b', flag: true }) },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 18, total_tokens: 23 },
        }),
      ),
    );
    gateA.resolve(
      jsonBytes(
        makeResponse({
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: JSON.stringify({ kind: 'a', count: 7 }) },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 10, total_tokens: 15 },
        }),
      ),
    );

    const [resultA, resultB] = await Promise.all([callA, callB]);
    expect(calls).toBe(2);
    expect(resultA.output).toEqual({ kind: 'a', count: 7 });
    expect(resultB.output).toEqual({ kind: 'b', flag: true });
  });

  it('rejects unsupported structured output before calling the exchange', async () => {
    const exchange = vi.fn(async () => jsonBytes(makeResponse()));
    const adapter = new CompatibleInvokeAdapter({
      profile: makeProfile({ structuredOutput: 'none' }),
      exchange,
    });

    await expect(
      adapter.invoke({
        ...makeRequest(),
        structuredOutput: { name: 'verdict', schema: z.object({ ok: z.boolean() }) },
      }),
    ).rejects.toMatchObject({ provider: 'openai-compatible', kind: 'invalid_request' });
    expect(exchange).not.toHaveBeenCalled();
  });

  it('rejects streaming explicitly without calling the exchange', async () => {
    const exchange = vi.fn(async () => jsonBytes(makeResponse()));
    const adapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange,
    });

    const stream = adapter.stream(makeRequest());
    await expect(async () => {
      for await (const _event of stream) {
        void _event;
      }
    }).rejects.toMatchObject({ provider: 'openai-compatible', kind: 'invalid_request' });
    expect(exchange).not.toHaveBeenCalled();
  });

  it('rejects pre-cancelled invocations before encoding or calling the exchange', async () => {
    const exchange = vi.fn(async () => jsonBytes(makeResponse()));
    const adapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange,
    });
    const controller = new AbortController();
    controller.abort();

    await expect(
      adapter.invoke(makeRequest(), { signal: controller.signal }),
    ).rejects.toMatchObject({ provider: 'openai-compatible', kind: 'cancelled' });
    expect(exchange).not.toHaveBeenCalled();
  });

  it('tracks surviving exchange work after cancellation without leaking late errors', async () => {
    const pending = deferred<Uint8Array>();
    const tracked: Promise<unknown>[] = [];
    let observedSignal: AbortSignal | undefined;

    const adapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange: async (_body, signal) => {
        observedSignal = signal;
        return pending.promise;
      },
    });

    const controller = new AbortController();
    const invocation = adapter.invoke(makeRequest(), {
      signal: controller.signal,
      trackCompletion: (work) => {
        tracked.push(work);
      },
    });

    controller.abort();
    await expect(invocation).rejects.toMatchObject({
      provider: 'openai-compatible',
      kind: 'cancelled',
    });
    expect(observedSignal?.aborted).toBe(true);
    expect(tracked).toHaveLength(1);

    let settled = false;
    void tracked[0]!.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    // Late rejection carrying transport text must resolve the tracked settlement signal cleanly.
    pending.reject(new Error(LEAK));
    await expect(tracked[0]).resolves.toBeUndefined();
  });

  it('enforces timeout deadline for interrupted exchanges', async () => {
    const pending = deferred<Uint8Array>();
    const tracked: Promise<unknown>[] = [];
    const adapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange: async () => pending.promise,
      timeoutMs: 100,
    });

    await expect(
      adapter.invoke(makeRequest(), {
        trackCompletion: (work) => {
          tracked.push(work);
        },
      }),
    ).rejects.toMatchObject({ provider: 'openai-compatible', kind: 'timeout' });
    expect(tracked).toHaveLength(1);
    pending.resolve(jsonBytes(makeResponse()));
    await expect(tracked[0]).resolves.toBeUndefined();
  });

  it('enforces the 1 MiB byte limit before fatal UTF-8 decoding', async () => {
    const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');
    const oversized = new Uint8Array(MAX_RESPONSE_BYTES + 1);
    oversized.fill(0xff);

    const adapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange: async () => oversized,
    });

    try {
      await adapter.invoke(makeRequest());
      expect.fail('Expected output_invalid');
    } catch (error) {
      expectSanitized(error, 'output_invalid');
    }
    expect(decodeSpy).not.toHaveBeenCalled();
  });

  it('rejects malformed UTF-8 bytes and non-Uint8Array values without leaking bytes', async () => {
    const malformed = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
    const malformedAdapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange: async () => malformed,
    });
    try {
      await malformedAdapter.invoke(makeRequest());
      expect.fail('Expected output_invalid');
    } catch (error) {
      expectSanitized(error, 'output_invalid');
    }

    const wrongTypeAdapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange: async () => JSON.stringify(makeResponse()) as unknown as Uint8Array,
    });
    try {
      await wrongTypeAdapter.invoke(makeRequest());
      expect.fail('Expected output_invalid');
    } catch (error) {
      expectSanitized(error, 'output_invalid');
    }
  });

  it('accepts a valid subarray Uint8Array view within the byte limit', async () => {
    const payload = jsonBytes(makeResponse());
    const backing = new Uint8Array(payload.byteLength + 64);
    backing.set(payload, 16);
    const view = backing.subarray(16, 16 + payload.byteLength);

    const adapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange: async () => view,
    });
    const result = await adapter.invoke(makeRequest());
    expect(result.text).toBe('Answer 世界');
  });

  it('normalizes exchange failures and refusals without retaining transport text', async () => {
    const unknownAdapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange: async () => {
        throw new Error(`boom ${LEAK}`);
      },
    });
    try {
      await unknownAdapter.invoke(makeRequest());
      expect.fail('Expected unknown');
    } catch (error) {
      expectSanitized(error, 'unknown');
    }

    const rateLimitedAdapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange: async () => {
        throw Object.assign(new Error(LEAK), { status: 429 });
      },
    });
    try {
      await rateLimitedAdapter.invoke(makeRequest());
      expect.fail('Expected rate_limited');
    } catch (error) {
      expectSanitized(error, 'rate_limited', 429);
    }

    const resetAdapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange: async () => {
        throw Object.assign(new Error(LEAK), { code: 'ECONNRESET' });
      },
    });
    try {
      await resetAdapter.invoke(makeRequest());
      expect.fail('Expected unavailable');
    } catch (error) {
      expectSanitized(error, 'unavailable');
    }

    const forgedErrorAdapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange: async () => {
        throw new ProviderError({ provider: LEAK, kind: 'authentication' });
      },
    });
    try {
      await forgedErrorAdapter.invoke(makeRequest());
      expect.fail('Expected authentication');
    } catch (error) {
      expectSanitized(error, 'authentication');
    }

    const refusalAdapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange: async () =>
        jsonBytes(
          makeResponse({
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: null, refusal: LEAK },
                finish_reason: 'stop',
              },
            ],
          }),
        ),
    });
    try {
      await refusalAdapter.invoke(makeRequest());
      expect.fail('Expected content_filtered');
    } catch (error) {
      expectSanitized(error, 'content_filtered');
    }
  });

  it('ignores throwing trackCompletion observers without abandoning the invocation', async () => {
    const adapter = new CompatibleInvokeAdapter({
      profile: makeProfile(),
      exchange: async () => jsonBytes(makeResponse()),
    });
    const result = await adapter.invoke(makeRequest(), {
      trackCompletion: () => {
        throw new Error(LEAK);
      },
    });
    expect(result.text).toBe('Answer 世界');
  });
});
