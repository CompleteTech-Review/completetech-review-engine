import { ProviderError, type ProviderRequest } from '@ctr/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  defineOpenAICompatibleProfile,
  encodeOpenAICompatibleRequest,
  type OpenAICompatibleProfile,
  type OpenAICompatibleProfileInput,
} from '../src/openai-compatible-codec.js';

const declaration: OpenAICompatibleProfileInput = {
  family: 'vllm',
  model: 'synthetic-model',
  responseModel: 'synthetic-model',
  outputTokenField: 'max_tokens',
  structuredOutput: 'none',
};
const request = (): ProviderRequest => ({
  model: 'synthetic-model',
  messages: [{ role: 'user', content: 'synthetic prompt' }],
  maxOutputTokens: 16,
});
const profile = (overrides: Partial<OpenAICompatibleProfileInput> = {}) =>
  defineOpenAICompatibleProfile({ ...declaration, ...overrides });
// Hand-authored protocol fixtures; no server or measured capability evidence.
const response = () => ({
  id: 'synthetic-completion',
  object: 'chat.completion',
  created: 1,
  model: 'synthetic-model',
  choices: [
    { index: 0, message: { role: 'assistant', content: 'Answer 世界' }, finish_reason: 'stop' },
  ],
  usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
});
const encoded = () => encodeOpenAICompatibleRequest(profile(), request());
const LEAK = 'synthetic-secret-prompt-provider-error';

function sanitized(error: unknown, kind: string) {
  expect(error).toBeInstanceOf(ProviderError);
  expect(error).toMatchObject({ provider: 'openai-compatible', kind, retryable: false });
  expect((error as Error).message).toBe(`openai-compatible call failed: ${kind}`);
  expect(JSON.stringify(error)).not.toContain(LEAK);
  expect((error as Error).stack).not.toContain(LEAK);
  expect(error).not.toHaveProperty('cause');
}

async function rejected(raw: unknown, kind = 'output_invalid') {
  const call = encoded();
  try {
    await call.decode(typeof raw === 'string' ? raw : JSON.stringify(raw));
    expect.fail('Expected rejection');
  } catch (error) {
    sanitized(error, kind);
  }
}

function invalidRequest(input: unknown) {
  expect(() => encodeOpenAICompatibleRequest(profile(), input as ProviderRequest)).toThrow(
    'openai-compatible call failed: invalid_request',
  );
}

describe('partial offline OpenAI-compatible codec', () => {
  it.each(['vllm', 'sglang', 'ollama', 'llama.cpp', 'openrouter'] as const)(
    'uses explicit declarations with the %s family label',
    async (family) => {
      const selected = profile({ family });
      expect(Object.isFrozen(selected)).toBe(true);
      expect(Object.isFrozen(selected.capabilities)).toBe(true);
      expect(selected.capabilities).toEqual({
        streaming: false,
        toolCalls: false,
        structuredOutput: false,
      });
      const call = encodeOpenAICompatibleRequest(selected, request());
      expect(Object.isFrozen(call)).toBe(true);
      expect(JSON.parse(call.body)).toEqual({
        model: 'synthetic-model',
        messages: request().messages,
        stream: false,
        n: 1,
        max_tokens: 16,
      });
      expect(await call.decode(JSON.stringify(response()))).toEqual({
        provider: 'openai-compatible',
        model: 'synthetic-model',
        text: 'Answer 世界',
        output: undefined,
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 3 },
      });
    },
  );

  it.each(
    (['vllm', 'sglang', 'ollama', 'llama.cpp', 'openrouter'] as const).flatMap((family) =>
      (['max_tokens', 'max_completion_tokens'] as const).flatMap((outputTokenField) =>
        (['none', 'json_object', 'json_schema'] as const).map((structuredOutput) => ({
          family,
          outputTokenField,
          structuredOutput,
        })),
      ),
    ),
  )('round-trips the explicit combination %j', async (declaration) => {
    const structured = declaration.structuredOutput !== 'none';
    const call = encodeOpenAICompatibleRequest(profile(declaration), {
      ...request(),
      ...(structured ? { structuredOutput: { name: 'answer', schema: z.string() } } : {}),
    });
    expect(JSON.parse(call.body)).toHaveProperty(declaration.outputTokenField, 16);
    const raw = response();
    raw.choices[0]!.message.content = structured ? '"Answer"' : 'Answer';
    expect((await call.decode(JSON.stringify(raw))).output).toBe(structured ? 'Answer' : undefined);
  });

  it('requires an explicit alias and token field, independent of the family', async () => {
    const call = encodeOpenAICompatibleRequest(
      profile({
        family: 'ollama',
        responseModel: 'synthetic-canonical',
        outputTokenField: 'max_completion_tokens',
      }),
      request(),
    );
    expect(JSON.parse(call.body)).toHaveProperty('max_completion_tokens', 16);
    expect(JSON.parse(call.body)).not.toHaveProperty('max_tokens');
    await expect(call.decode(JSON.stringify(response()))).rejects.toMatchObject({
      kind: 'output_invalid',
    });
    const raw = response();
    raw.model = 'synthetic-canonical';
    raw.choices[0]!.finish_reason = 'length';
    expect(await call.decode(JSON.stringify(raw))).toMatchObject({
      model: 'synthetic-model',
      finishReason: 'length',
    });
  });

  it('keeps concurrent endpoint declarations and response identities independent', async () => {
    const first = encodeOpenAICompatibleRequest(
      profile({ family: 'vllm', responseModel: 'first-alias', structuredOutput: 'json_object' }),
      { ...request(), structuredOutput: { name: 'answer', schema: z.string() } },
    );
    const second = encodeOpenAICompatibleRequest(
      profile({
        family: 'ollama',
        responseModel: 'second-alias',
        outputTokenField: 'max_completion_tokens',
      }),
      request(),
    );
    expect(JSON.parse(first.body)).toMatchObject({
      max_tokens: 16,
      response_format: { type: 'json_object' },
    });
    expect(JSON.parse(second.body)).toHaveProperty('max_completion_tokens', 16);
    expect(JSON.parse(second.body)).not.toHaveProperty('response_format');
    const firstResponse = response();
    firstResponse.model = 'first-alias';
    firstResponse.choices[0]!.message.content = '"first"';
    const secondResponse = response();
    secondResponse.model = 'second-alias';
    secondResponse.choices[0]!.message.content = '"second"';
    const [acceptedFirst, acceptedSecond, deniedFirst, deniedSecond] = await Promise.allSettled([
      first.decode(JSON.stringify(firstResponse)),
      second.decode(JSON.stringify(secondResponse)),
      first.decode(JSON.stringify({ ...firstResponse, model: secondResponse.model })),
      second.decode(JSON.stringify({ ...secondResponse, model: firstResponse.model })),
    ]);
    expect(acceptedFirst).toMatchObject({ status: 'fulfilled', value: { output: 'first' } });
    expect(acceptedSecond).toMatchObject({ status: 'fulfilled', value: { text: '"second"' } });
    expect(deniedFirst).toMatchObject({ status: 'rejected', reason: { kind: 'output_invalid' } });
    expect(deniedSecond).toMatchObject({ status: 'rejected', reason: { kind: 'output_invalid' } });
  });

  it.each([
    { family: 'openai' },
    { outputTokenField: undefined },
    { structuredOutput: 'automatic' },
    { model: ' padded ' },
    { responseModel: '' },
    { model: '\ud800' },
    { endpoint: LEAK },
    { apiKey: LEAK },
    { fetch: () => undefined },
    { streaming: true },
  ])('rejects invalid or transport-bearing profile %j', (override) => {
    expect(() =>
      defineOpenAICompatibleProfile({
        ...declaration,
        ...override,
      } as OpenAICompatibleProfileInput),
    ).toThrow('openai-compatible call failed: invalid_request');
  });

  it('does not treat a declared response identity as a wildcard or accept forged profiles', async () => {
    const call = encodeOpenAICompatibleRequest(profile({ responseModel: '*' }), request());
    await expect(call.decode(JSON.stringify(response()))).rejects.toMatchObject({
      kind: 'output_invalid',
    });
    expect(() => encodeOpenAICompatibleRequest({ ...profile() }, request())).toThrow(ProviderError);
    expect(() => encodeOpenAICompatibleRequest({} as OpenAICompatibleProfile, request())).toThrow(
      ProviderError,
    );
  });

  it('owns profile, request and schema snapshots and never invokes DTO accessors', async () => {
    const input = { ...declaration };
    const selected = defineOpenAICompatibleProfile(input);
    input.responseModel = LEAK;
    const source = { ...request(), messages: [{ role: 'user' as const, content: 'original' }] };
    const call = encodeOpenAICompatibleRequest(selected, source);
    source.messages[0]!.content = LEAK;
    source.maxOutputTokens = 1;
    expect(call.body).toContain('original');
    expect(call.body).not.toContain(LEAK);
    await expect(call.decode(JSON.stringify(response()))).resolves.toHaveProperty(
      'text',
      'Answer 世界',
    );
    const getter = vi.fn(() => {
      throw new Error(LEAK);
    });
    const hostile = Object.defineProperty(request(), 'model', { get: getter });
    invalidRequest(hostile);
    expect(() =>
      defineOpenAICompatibleProfile(
        Object.defineProperty({ ...declaration }, 'model', { get: getter }),
      ),
    ).toThrow(ProviderError);
    const messages = [Object.defineProperty({ role: 'user' }, 'content', { get: getter })];
    invalidRequest({ ...request(), messages });
    invalidRequest({ ...request(), messages: Object.defineProperty([{}], '0', { get: getter }) });
    expect(getter).not.toHaveBeenCalled();
  });

  it.each([
    { model: 'other' },
    { maxOutputTokens: undefined },
    { maxOutputTokens: 0 },
    { maxOutputTokens: -1 },
    { maxOutputTokens: 1.5 },
    { maxOutputTokens: 8193 },
    { maxOutputTokens: Number.MAX_SAFE_INTEGER + 1 },
    { messages: [] },
    { messages: [{ role: 'tool', content: LEAK }] },
    { messages: [{ role: 'user', content: '' }] },
    { messages: [{ role: 'user', content: '\ud800' }] },
    { messages: [{ role: 'user', content: 'x', tool_calls: [] }] },
    { stream: true },
    { tools: [] },
    { endpoint: LEAK },
    { reasoning: {} },
    { structuredOutput: { name: 'answer', schema: z.string() } },
  ])('rejects unsupported or invalid request %j', (override) =>
    invalidRequest({ ...request(), ...override }),
  );

  it('rejects custom prototypes, sparse/custom arrays, excessive messages and byte limits', async () => {
    invalidRequest(Object.assign(Object.create({ tools: [] }) as object, request()));
    invalidRequest({ ...request(), messages: new Array(2) });
    invalidRequest({ ...request(), messages: Object.assign(request().messages, { hidden: true }) });
    invalidRequest({
      ...request(),
      messages: Array.from({ length: 129 }, () => ({ role: 'user', content: 'x' })),
    });
    invalidRequest({ ...request(), messages: [{ role: 'user', content: 'x'.repeat(256 * 1024) }] });
    invalidRequest({ ...request(), messages: [{ role: 'user', content: '世'.repeat(100_000) }] });
    await rejected(' '.repeat(1024 * 1024 + 1));
    await rejected(JSON.stringify({ ...response(), extra: '世'.repeat(400_000) }));
  });

  it('enforces exact serialized byte, identity, message-count and token boundaries', async () => {
    const minimal = { ...request(), messages: [{ role: 'user' as const, content: 'x' }] };
    const overhead = Buffer.byteLength(encodeOpenAICompatibleRequest(profile(), minimal).body) - 1;
    for (const size of [256 * 1024 - 1, 256 * 1024]) {
      const call = encodeOpenAICompatibleRequest(profile(), {
        ...minimal,
        messages: [{ role: 'user', content: 'x'.repeat(size - overhead) }],
      });
      expect(Buffer.byteLength(call.body)).toBe(size);
    }
    invalidRequest({
      ...minimal,
      messages: [{ role: 'user', content: 'x'.repeat(256 * 1024 + 1 - overhead) }],
    });
    invalidRequest({ ...minimal, messages: [{ role: 'user', content: '\n'.repeat(131_072) }] });
    for (const size of [1024 * 1024 - 1, 1024 * 1024]) {
      const json = JSON.stringify(response());
      await expect(
        encoded().decode(json + ' '.repeat(size - Buffer.byteLength(json))),
      ).resolves.toHaveProperty('text', 'Answer 世界');
    }
    for (const length of [255, 256]) {
      const model = 'x'.repeat(length);
      expect(
        encodeOpenAICompatibleRequest(profile({ model }), { ...request(), model }).body,
      ).toContain(model);
    }
    expect(() => profile({ model: 'x'.repeat(257) })).toThrow(ProviderError);
    for (const length of [127, 128]) {
      expect(
        encodeOpenAICompatibleRequest(profile(), {
          ...minimal,
          messages: Array.from({ length }, () => minimal.messages[0]!),
        }).body,
      ).toContain('x');
    }
    for (const maxOutputTokens of [1, 8192]) {
      expect(
        JSON.parse(
          encodeOpenAICompatibleRequest(profile(), { ...request(), maxOutputTokens }).body,
        ),
      ).toHaveProperty('max_tokens', maxOutputTokens);
    }
  });

  it('isolates decoders across models, schemas and per-request budgets', async () => {
    const selected = profile({ structuredOutput: 'json_object' });
    const first = encodeOpenAICompatibleRequest(selected, {
      ...request(),
      maxOutputTokens: 2,
      structuredOutput: { name: 'first', schema: z.string() },
    });
    const second = encodeOpenAICompatibleRequest(selected, {
      ...request(),
      maxOutputTokens: 3,
      structuredOutput: { name: 'second', schema: z.number() },
    });
    const raw = response();
    raw.choices[0]!.message.content = '42';
    await expect(second.decode(JSON.stringify(raw))).resolves.toHaveProperty('output', 42);
    await expect(first.decode(JSON.stringify(raw))).rejects.toMatchObject({
      kind: 'output_invalid',
    });
    raw.usage = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 };
    await expect(first.decode(JSON.stringify(raw))).rejects.toMatchObject({
      kind: 'output_invalid',
    });
    raw.choices[0]!.message.content = '"accepted"';
    await expect(first.decode(JSON.stringify(raw))).resolves.toHaveProperty('output', 'accepted');
    const other = encodeOpenAICompatibleRequest(profile({ responseModel: 'other' }), request());
    await expect(other.decode(JSON.stringify(raw))).rejects.toMatchObject({
      kind: 'output_invalid',
    });
  });

  it('sanitizes reflection failures including attacker-labelled ProviderError', () => {
    for (const thrown of [
      new Error(LEAK),
      new ProviderError({ provider: LEAK, kind: 'unknown' }),
      LEAK,
    ]) {
      const hostile = new Proxy(request(), {
        ownKeys() {
          throw thrown;
        },
      });
      try {
        encodeOpenAICompatibleRequest(profile(), hostile);
        expect.fail('Expected rejection');
      } catch (error) {
        sanitized(error, 'invalid_request');
      }
    }
  });

  it.each(['json_object', 'json_schema'] as const)(
    'locally validates explicit %s output',
    async (mode) => {
      const shape = { answer: z.string() };
      const call = encodeOpenAICompatibleRequest(profile({ structuredOutput: mode }), {
        ...request(),
        structuredOutput: { name: 'answer', schema: z.object(shape) },
      });
      shape.answer = z.string().min(100);
      const wire = JSON.parse(call.body) as {
        response_format: { type: string; json_schema?: { strict: boolean } };
      };
      expect(wire.response_format.type).toBe(mode);
      if (mode === 'json_schema') expect(wire.response_format.json_schema?.strict).toBe(false);
      const raw = response();
      raw.choices[0]!.message.content = '{"answer":"original"}';
      expect((await call.decode(JSON.stringify(raw))).output).toEqual({ answer: 'original' });
      for (const content of ['{"answer":4}', '{', LEAK]) {
        raw.choices[0]!.message.content = content;
        await expect(call.decode(JSON.stringify(raw))).rejects.toMatchObject({
          kind: 'output_invalid',
        });
      }
    },
  );

  it.each(
    (['json_object', 'json_schema'] as const).flatMap((mode) =>
      ['value', 'key'].flatMap((location) =>
        [0xd800, 0xdc00].map((unit) => ({ mode, location, unit })),
      ),
    ),
  )('rejects escaped lone surrogates in structured output %j', async ({ mode, location, unit }) => {
    const malformed = String.fromCharCode(unit);
    const key = location === 'key' ? malformed : 'answer';
    const call = encodeOpenAICompatibleRequest(profile({ structuredOutput: mode }), {
      ...request(),
      structuredOutput: {
        name: 'answer',
        schema: z.object({ nested: z.array(z.object({ [key]: z.string() })) }),
      },
    });
    const raw = response();
    raw.choices[0]!.message.content = JSON.stringify({
      nested: [{ [key]: location === 'value' ? `${LEAK}${malformed}` : 'valid' }],
    });
    await call.decode(JSON.stringify(raw)).then(
      () => expect.fail('Expected malformed structured Unicode rejection'),
      (error: unknown) => sanitized(error, 'output_invalid'),
    );
  });

  it.each(['json_object', 'json_schema'] as const)(
    'preserves empty strings and paired Unicode in %s structured values and keys',
    async (mode) => {
      const call = encodeOpenAICompatibleRequest(profile({ structuredOutput: mode }), {
        ...request(),
        structuredOutput: {
          name: 'answer',
          schema: z.object({ nested: z.array(z.object({ '': z.string(), '😀': z.string() })) }),
        },
      });
      const expected = { nested: [{ '': '', '😀': '😀' }] };
      const raw = response();
      raw.choices[0]!.message.content = JSON.stringify(expected);
      await expect(call.decode(JSON.stringify(raw))).resolves.toHaveProperty('output', expected);
    },
  );

  it.each(['json_object', 'json_schema'] as const)(
    'enforces the independent 64 KiB normalized declaration limit in %s',
    async (mode) => {
      const normalized = (schema: z.ZodType) =>
        JSON.stringify(
          z.toJSONSchema(schema, {
            target: 'draft-7',
            io: 'output',
            cycles: 'throw',
            unrepresentable: 'throw',
          }),
        );
      const overhead = Buffer.byteLength(normalized(z.literal('')));
      for (const size of [64 * 1024 - 1, 64 * 1024, 64 * 1024 + 1]) {
        const value = 'x'.repeat(size - overhead);
        const schema = z.literal(value);
        expect(Buffer.byteLength(normalized(schema))).toBe(size);
        const encode = () =>
          encodeOpenAICompatibleRequest(profile({ structuredOutput: mode }), {
            ...request(),
            structuredOutput: { name: 'answer', schema },
          });
        if (size > 64 * 1024) {
          expect(encode).toThrow('openai-compatible call failed: invalid_request');
        } else {
          const call = encode();
          const raw = response();
          raw.choices[0]!.message.content = JSON.stringify(value);
          await expect(call.decode(JSON.stringify(raw))).resolves.toHaveProperty('output', value);
        }
      }
    },
  );

  it.each(['json_object', 'json_schema'] as const)(
    'rejects an oversized local enum declaration in %s',
    (mode) => {
      const enumValues = Array.from(
        { length: 2001 },
        (_, index) => String(index).padStart(4, '0') + 'x'.repeat(1024),
      );
      expect(() =>
        encodeOpenAICompatibleRequest(profile({ structuredOutput: mode }), {
          ...request(),
          structuredOutput: { name: 'answer', schema: z.enum(enumValues) },
        }),
      ).toThrow('openai-compatible call failed: invalid_request');
    },
  );

  it('rejects schema callbacks without executing them', () => {
    const callback = vi.fn(() => true);
    expect(() =>
      encodeOpenAICompatibleRequest(profile({ structuredOutput: 'json_schema' }), {
        ...request(),
        structuredOutput: { name: 'answer', schema: z.string().refine(callback) },
      }),
    ).toThrow(ProviderError);
    expect(callback).not.toHaveBeenCalled();
  });

  it.each(['model', 'id', 'object', 'created', 'choices', 'usage'])(
    'rejects a missing %s',
    async (key) => {
      const raw: Record<string, unknown> = response();
      delete raw[key];
      await rejected(raw);
    },
  );
  it.each([
    { model: 'wrong' },
    { id: '' },
    { object: 'chat.completion.chunk' },
    { created: -1 },
    { choices: [] },
    { choices: [response().choices[0], response().choices[0]] },
    { error: { message: LEAK, code: 'invalid_api_key' } },
    { extra: LEAK },
  ])('rejects invalid envelope %j', async (override) => rejected({ ...response(), ...override }));
  it.each([
    { index: 1 },
    { finish_reason: null },
    { finish_reason: 'tool_calls' },
    { finish_reason: 'unknown' },
    { logprobs: {} },
    { message: { role: 'user', content: LEAK } },
    { message: { role: 'assistant', content: [] } },
    { message: { role: 'assistant', content: '' } },
    { message: { role: 'assistant', content: '\ud800' } },
  ])('rejects incomplete or unsupported choice %j', async (override) => {
    await rejected({ ...response(), choices: [{ ...response().choices[0], ...override }] });
  });
  it.each([
    'tool_calls',
    'function_call',
    'audio',
    'reasoning',
    'reasoning_content',
    'reasoning_details',
  ])('rejects unsupported %s content', async (key) => {
    const choice = response().choices[0]!;
    await rejected({
      ...response(),
      choices: [{ ...choice, message: { ...choice.message, [key]: LEAK } }],
    });
  });
  it('classifies explicit refusals without retaining their text', async () => {
    const choice = response().choices[0]!;
    await rejected(
      { ...response(), choices: [{ ...choice, finish_reason: 'content_filter' }] },
      'content_filtered',
    );
    await rejected(
      { ...response(), choices: [{ ...choice, message: { ...choice.message, refusal: LEAK } }] },
      'content_filtered',
    );
  });
  it.each([
    {},
    { prompt_tokens: -1 },
    { completion_tokens: 1.5 },
    { prompt_tokens: Number.MAX_SAFE_INTEGER + 1 },
    {
      prompt_tokens: Number.MAX_SAFE_INTEGER,
      completion_tokens: 1,
      total_tokens: Number.MAX_SAFE_INTEGER,
    },
    { completion_tokens: 17, total_tokens: 27 },
    { total_tokens: 999 },
    { total_tokens: undefined },
    { completion_tokens_details: { reasoning_tokens: 1 } },
    { prompt_tokens_details: { audio_tokens: 1 } },
    { prompt_tokens_details: { cached_tokens: 11 } },
    { completion_tokens_details: { reasoning_tokens: -1 } },
  ])('rejects invalid, inconsistent or unsupported usage %j', async (override) => {
    await rejected({
      ...response(),
      usage: Object.keys(override).length ? { ...response().usage, ...override } : {},
    });
  });
  it('accepts bounded cache accounting and zero unsupported token details', async () => {
    const raw = {
      ...response(),
      usage: {
        ...response().usage,
        prompt_tokens_details: { cached_tokens: 3, audio_tokens: 0 },
        completion_tokens_details: { reasoning_tokens: 0, audio_tokens: 0 },
      },
    };
    expect((await encoded().decode(JSON.stringify(raw))).usage).toEqual({
      inputTokens: 10,
      outputTokens: 3,
    });
  });
  it.each(['{', LEAK, '\ud800', 'null', '[]', '"text"'])('sanitizes malformed JSON %j', (raw) =>
    rejected(raw),
  );
  it('accepts only JSON strings at the decoder boundary', async () => {
    await expect(encoded().decode(response() as unknown as string)).rejects.toMatchObject({
      kind: 'output_invalid',
    });
  });
});
