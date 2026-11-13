import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ProviderError,
  type ProviderErrorKind,
  type ProviderRequest,
  type ProviderStreamEvent,
} from '@ctr/core';
import {
  MissingPromptFixtureError,
  MockProviderAdapter,
  PROMPT_FIXTURE_IDENTITY,
  definePromptFixtures,
  promptFixtureKey,
  type MockProviderFixture,
} from '../src/index.js';
import { requestReadingNames } from './offline-adapter-contract.js';

const verdictSchema = z.object({ decision: z.enum(['approve', 'block']), score: z.number() });

const base: ProviderRequest<unknown> = {
  model: 'review-small',
  messages: [
    { role: 'system', content: 'You review diffs.' },
    { role: 'user', content: 'Is this change safe?' },
  ],
};

/** The base request with a structured output of the given schema. */
function withSchemaOf(schema: z.ZodType, name = 'verdict'): ProviderRequest<unknown> {
  return { ...base, structuredOutput: { name, schema } };
}

const FIXTURE: MockProviderFixture = {
  outcome: 'success',
  text: 'No blocking issues.',
  usage: { inputTokens: 12, outputTokens: 4 },
};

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

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

function kindOf(error: unknown): ProviderErrorKind | 'not-provider-error' {
  return error instanceof ProviderError ? error.kind : 'not-provider-error';
}

describe('prompt identity', () => {
  it('pins the v1 digests so an accidental canonicalization change fails loudly', () => {
    expect(PROMPT_FIXTURE_IDENTITY).toBe('ctr-prompt-fixture/v1');
    expect(
      promptFixtureKey({
        model: 'review-small',
        messages: [{ role: 'user', content: 'Is this change safe?' }],
      }),
    ).toBe('sha256:ace86e470309c21c55e2f24702d6bf9c86eb9cbd60528555df5137b9784b73d9');
    expect(
      promptFixtureKey({
        model: 'review-small',
        messages: [
          { role: 'system', content: 'You review diffs.' },
          { role: 'user', content: 'Is this change safe?' },
        ],
        maxOutputTokens: 256,
        structuredOutput: { name: 'verdict', schema: verdictSchema },
      }),
    ).toBe('sha256:83d6b41562e564feb2c9ff80e3e7e9c5767129322697b23d92485c58a8a41c5c');
  });

  it('gives the same key for the same prompt across calls and copies', () => {
    const copy = structuredClone(base);
    const key = promptFixtureKey(base);

    expect(promptFixtureKey(base)).toBe(key);
    expect(promptFixtureKey(copy)).toBe(key);
    expect(key).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('gives different keys for every response-affecting difference', () => {
    const single = (role: 'system' | 'user' | 'assistant', content = 'Is this change safe?') => ({
      model: base.model,
      messages: [{ role, content }],
    });
    const requests: ProviderRequest<unknown>[] = [
      base,
      { ...base, model: 'review-large' },
      { ...base, messages: [...base.messages].reverse() },
      {
        ...base,
        messages: [base.messages[0]!, { role: 'user', content: 'Is this change safe? ' }],
      },
      { ...base, messages: [base.messages[0]!, { role: 'user', content: 'is this change safe?' }] },
      { ...base, messages: [base.messages[0]!] },
      { ...base, messages: [...base.messages, { role: 'assistant', content: 'Yes.' }] },
      // role only: the same single content under each role
      single('system'),
      single('user'),
      single('assistant'),
      // message boundaries: one message versus two
      { model: base.model, messages: [{ role: 'user', content: 'ab' }] },
      {
        model: base.model,
        messages: [
          { role: 'user', content: 'a' },
          { role: 'user', content: 'b' },
        ],
      },
      // options
      { ...base, maxOutputTokens: 10 },
      { ...base, maxOutputTokens: 20 },
      // structured output: name, field set, field order, enum set and order, wrappers
      { ...base, structuredOutput: { name: 'verdict', schema: verdictSchema } },
      withSchemaOf(verdictSchema, 'other'),
      withSchemaOf(z.object({ decision: z.string() })),
      withSchemaOf(z.object({ score: z.number(), decision: z.enum(['approve', 'block']) })),
      withSchemaOf(z.object({ decision: z.enum(['block', 'approve']), score: z.number() })),
      withSchemaOf(
        z.object({ decision: z.enum(['approve', 'block']).nullable(), score: z.number() }),
      ),
      withSchemaOf(
        z.object({ decision: z.enum(['approve', 'block']).optional(), score: z.number() }),
      ),
      withSchemaOf(z.object({ decision: z.string().nonoptional() })),
      withSchemaOf(z.object({ decision: z.literal('approve'), score: z.number() })),
      // scalar types and literal value types
      withSchemaOf(z.object({ decision: z.boolean() })),
      withSchemaOf(z.object({ decision: z.null() })),
      withSchemaOf(z.object({ decision: z.literal(1) })),
      withSchemaOf(z.object({ decision: z.literal('1') })),
      withSchemaOf(z.object({ decision: z.literal(true) })),
      withSchemaOf(z.array(z.string())),
      withSchemaOf(z.array(z.number())),
    ];

    const keys = requests.map((request) => promptFixtureKey(request));

    expect(requests).toHaveLength(30);
    expect(new Set(keys).size).toBe(requests.length);
  });

  it('keys enum values in Object.values order of the entries', () => {
    const keyOf = (values: [string, ...string[]]) =>
      promptFixtureKey(withSchemaOf(z.object({ choice: z.enum(values) })));

    // Integer-like values are ordered ascending by JavaScript object key rules.
    expect(keyOf(['2', '1'])).toBe(keyOf(['1', '2']));
    // Other values keep the order they were declared in.
    expect(keyOf(['b', 'a'])).not.toBe(keyOf(['a', 'b']));
  });

  it('rejects an unsupported schema before hashing it', () => {
    const checked = z.object({ decision: z.string().min(1) });

    expect(() =>
      promptFixtureKey({ ...base, structuredOutput: { name: 'verdict', schema: checked } }),
    ).toThrow(ProviderError);
  });

  it('rejects a structured output name that is not a string', () => {
    const request = {
      ...base,
      structuredOutput: { name: 42, schema: verdictSchema },
    } as unknown as ProviderRequest<unknown>;

    const error = errorOfSync(() => promptFixtureKey(request));
    expect(error).toBeInstanceOf(ProviderError);
    expect(kindOf(error)).toBe('invalid_request');
  });

  it('rejects an empty structured output name before hashing', () => {
    const error = errorOfSync(() => promptFixtureKey(withSchemaOf(verdictSchema, '')));
    expect(error).toBeInstanceOf(ProviderError);
    expect(kindOf(error)).toBe('invalid_request');
  });

  it('keys a structured output by the one name it reads, even when a later read differs', () => {
    const { request, reads } = requestReadingNames(['verdict', ''], {
      base,
      schema: verdictSchema,
    });

    expect(promptFixtureKey(request)).toBe(promptFixtureKey(withSchemaOf(verdictSchema)));
    expect(reads()).toBe(1);
  });

  it('rejects a structured output whose first read is empty, whatever later reads say', () => {
    const { request } = requestReadingNames(['', 'verdict'], { base, schema: verdictSchema });

    const error = errorOfSync(() => promptFixtureKey(request));
    expect(kindOf(error)).toBe('invalid_request');
  });

  it('keeps the v1 digest of a valid name with padding and non-ASCII characters', () => {
    // Pinned before the name guard existed. A valid name's bytes must not change identity.
    expect(promptFixtureKey(withSchemaOf(verdictSchema, ' verdicté 🙂 '))).toBe(
      'sha256:0373cd3a35e55538dec12fc69afcc14fb3a22b5132bb918d844de6e0347af6c9',
    );
  });
});

describe('definePromptFixtures', () => {
  it('refuses to build a set with an empty structured output name, as a TypeError', () => {
    expect(() =>
      definePromptFixtures([{ request: withSchemaOf(verdictSchema, ''), fixture: FIXTURE }]),
    ).toThrow(TypeError);
  });

  it('keys a getter-backed entry on the name it read, and holds no key for a later empty read', () => {
    const { request } = requestReadingNames(['verdict', ''], { base, schema: verdictSchema });

    const set = definePromptFixtures([{ request, fixture: FIXTURE }]);

    expect(set.keys()).toEqual([promptFixtureKey(withSchemaOf(verdictSchema))]);
  });

  it('builds a set with a size and sorted keys', () => {
    const set = definePromptFixtures([
      { request: base, fixture: FIXTURE },
      {
        request: { ...base, model: 'review-large' },
        fixture: { outcome: 'error', rawError: { status: 429 } },
      },
    ]);

    expect(set.size).toBe(2);
    expect(set.keys()).toEqual([...set.keys()].sort());
    expect(set.keys()).toContain(promptFixtureKey(base));
  });

  it('rejects two fixtures for one prompt even when they are identical', () => {
    expect(() =>
      definePromptFixtures([
        { request: base, fixture: FIXTURE },
        { request: structuredClone(base), fixture: FIXTURE },
      ]),
    ).toThrow(TypeError);
  });

  it('rejects an invalid request with a TypeError, not a ProviderError', () => {
    const error = errorOfSync(() =>
      definePromptFixtures([{ request: { ...base, model: ' review-small' }, fixture: FIXTURE }]),
    );

    expect(error).toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it.each<[string, MockProviderFixture]>([
    [
      'a negative usage count',
      { outcome: 'success', text: 'x', usage: { inputTokens: -1, outputTokens: 0 } },
    ],
    [
      'a non-string text',
      {
        outcome: 'success',
        text: 3,
        usage: { inputTokens: 1, outputTokens: 1 },
      } as unknown as MockProviderFixture,
    ],
    [
      'an unknown finish reason',
      {
        outcome: 'success',
        text: 'x',
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'done',
      } as unknown as MockProviderFixture,
    ],
    ['an unknown outcome', { outcome: 'partial' } as unknown as MockProviderFixture],
  ])('rejects a malformed fixture with %s as a TypeError', (_label, fixture) => {
    const error = errorOfSync(() => definePromptFixtures([{ request: base, fixture }]));

    expect(error).toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it('keeps the fixture as it was when the set was built', () => {
    const usage = { inputTokens: 12, outputTokens: 4 };
    const set = definePromptFixtures([
      { request: base, fixture: { outcome: 'success', text: 'stored', usage } },
    ]);

    usage.inputTokens = 999;

    const stored = set.lookup(promptFixtureKey(base));
    expect(stored).toMatchObject({
      outcome: 'success',
      text: 'stored',
      usage: { inputTokens: 12 },
    });
  });

  it('throws MissingPromptFixtureError for a key that is not in the set', () => {
    const set = definePromptFixtures([{ request: base, fixture: FIXTURE }]);

    expect(() => set.lookup('sha256:' + '0'.repeat(64))).toThrow(MissingPromptFixtureError);
  });
});

describe('MockProviderAdapter with a fixture set', () => {
  const set = () => definePromptFixtures([{ request: base, fixture: FIXTURE }]);

  it('returns the same fixture for the same prompt, across instances and calls', async () => {
    const first = new MockProviderAdapter({ fixtures: set() });
    const second = new MockProviderAdapter({ fixtures: set() });

    const responses = await Promise.all([
      first.invoke(base),
      first.invoke(structuredClone(base)),
      second.invoke(base),
    ]);

    for (const response of responses) {
      expect(response).toEqual({
        provider: 'mock',
        model: 'review-small',
        text: 'No blocking issues.',
        output: undefined,
        finishReason: 'stop',
        usage: { inputTokens: 12, outputTokens: 4 },
      });
    }
  });

  it('streams the same events for the same prompt, and matches invoke', async () => {
    const provider = new MockProviderAdapter({ fixtures: set(), chunkSize: 4 });

    const firstRun = await collect(provider.stream(base));
    const secondRun = await collect(provider.stream(base));

    expect(firstRun.error).toBeUndefined();
    expect(secondRun.events).toEqual(firstRun.events);
    const text = firstRun.events
      .filter((event) => event.type === 'text_delta')
      .map((event) => event.text)
      .join('');
    expect(text).toBe('No blocking issues.');
    expect(firstRun.events.at(-1)).toEqual({
      type: 'completed',
      finishReason: 'stop',
      usage: { inputTokens: 12, outputTokens: 4 },
    });
  });

  it('parses structured output from the fixture text', async () => {
    const structured = { ...base, structuredOutput: { name: 'verdict', schema: verdictSchema } };
    const provider = new MockProviderAdapter({
      fixtures: definePromptFixtures([
        {
          request: structured,
          fixture: {
            outcome: 'success',
            text: '{"decision":"block","score":0.8}',
            usage: { inputTokens: 20, outputTokens: 9 },
          },
        },
      ]),
    });

    const response = await provider.invoke(structured);

    expect(response.output).toEqual({ decision: 'block', score: 0.8 });
  });

  it('serves no fixture for a schema or option that differs from the one stored', async () => {
    const provider = new MockProviderAdapter({ fixtures: set() });

    const withSchema = { ...base, structuredOutput: { name: 'verdict', schema: verdictSchema } };
    const withLimit = { ...base, maxOutputTokens: 10 };
    const reordered = { ...base, messages: [...base.messages].reverse() };

    for (const request of [withSchema, withLimit, reordered]) {
      const error = await errorOf(provider.invoke(request));
      expect(error).toBeInstanceOf(MissingPromptFixtureError);
    }
  });

  it('fails loudly for an unknown prompt, without echoing prompt text or fixture text', async () => {
    const secretPrompt = 'SENTINEL-PROMPT-BODY-7c1e';
    const provider = new MockProviderAdapter({ fixtures: set() });

    const error = await errorOf(
      provider.invoke({
        model: 'review-small',
        messages: [{ role: 'user', content: secretPrompt }],
      }),
    );

    expect(error).toBeInstanceOf(MissingPromptFixtureError);
    expect(error).not.toBeInstanceOf(ProviderError);
    expect((error as Error).message).not.toContain(secretPrompt);
    expect((error as Error).message).not.toContain('No blocking issues.');
    expect((error as MissingPromptFixtureError).key).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('fails the stream on its first step for an unknown prompt', async () => {
    const provider = new MockProviderAdapter({ fixtures: set() });

    const result = await collect(
      provider.stream({ model: 'other-model', messages: [{ role: 'user', content: 'Hi' }] }),
    );

    expect(result.events).toEqual([]);
    expect(result.error).toBeInstanceOf(MissingPromptFixtureError);
  });

  it('keeps the provider name out of the lookup', async () => {
    const shared = set();
    const named = new MockProviderAdapter({ provider: 'renamed', fixtures: shared });

    const response = await named.invoke(base);

    expect(response.provider).toBe('renamed');
    expect(response.text).toBe('No blocking issues.');
  });

  it('normalizes an error fixture from the set and does not keep its raw message', async () => {
    const leak = 'SENTINEL-RAW-PROVIDER-MESSAGE';
    const provider = new MockProviderAdapter({
      fixtures: definePromptFixtures([
        { request: base, fixture: { outcome: 'error', rawError: { status: 429, message: leak } } },
      ]),
    });

    const error = await errorOf(provider.invoke(base));

    expect(kindOf(error)).toBe('rate_limited');
    expect((error as ProviderError).retryable).toBe(true);
    expect((error as Error).message).not.toContain(leak);
  });

  it('applies a streamFailure from the set after its deltas', async () => {
    const provider = new MockProviderAdapter({
      chunkSize: 4,
      fixtures: definePromptFixtures([
        {
          request: base,
          fixture: {
            outcome: 'success',
            text: 'abcdefghij',
            usage: { inputTokens: 3, outputTokens: 3 },
            streamFailure: { afterChunks: 1, rawError: { status: 503 } },
          },
        },
      ]),
    });

    const result = await collect(provider.stream(base));

    expect(result.events).toEqual([{ type: 'text_delta', text: 'abcd' }]);
    expect(kindOf(result.error)).toBe('unavailable');
  });

  it('rejects an out-of-range streamFailure as a RangeError when the stream starts', async () => {
    const provider = new MockProviderAdapter({
      chunkSize: 4,
      fixtures: definePromptFixtures([
        {
          request: base,
          fixture: {
            outcome: 'success',
            text: 'abcdefghij',
            usage: { inputTokens: 3, outputTokens: 3 },
            streamFailure: { afterChunks: 9, rawError: { status: 503 } },
          },
        },
      ]),
    });

    const result = await collect(provider.stream(base));

    expect(result.events).toEqual([]);
    expect(result.error).toBeInstanceOf(RangeError);
  });

  it('requires exactly one of respond or fixtures', () => {
    const fixtures = set();
    const respond = () => FIXTURE;

    expect(() => new MockProviderAdapter({} as never)).toThrow(TypeError);
    expect(() => new MockProviderAdapter({ respond, fixtures } as unknown as never)).toThrow(
      TypeError,
    );
  });
});

describe('owned failures, build-time shape and the fixture-set brand', () => {
  it('keeps an error outcome kind when the caller changes the raw error afterwards', async () => {
    const raw: { status: number } = { status: 429 };
    const provider = new MockProviderAdapter({
      fixtures: definePromptFixtures([
        { request: base, fixture: { outcome: 'error', rawError: raw } },
      ]),
    });

    raw.status = 401;
    const first = kindOf(await errorOf(provider.invoke(base)));
    raw.status = 503;
    const second = kindOf(await errorOf(provider.invoke(base)));

    expect(first).toBe('rate_limited');
    expect(second).toBe('rate_limited');
  });

  it('keeps a stream failure kind when the caller changes its raw error afterwards', async () => {
    const raw: { status: number } = { status: 429 };
    const provider = new MockProviderAdapter({
      fixtures: definePromptFixtures([
        {
          request: base,
          fixture: {
            outcome: 'success',
            text: 'abc',
            usage: { inputTokens: 1, outputTokens: 1 },
            streamFailure: { afterChunks: 0, rawError: raw },
          },
        },
      ]),
    });

    raw.status = 401;
    const result = await collect(provider.stream(base));

    expect(result.events).toEqual([]);
    expect(kindOf(result.error)).toBe('rate_limited');
  });

  it('returns frozen failure data that cannot be changed through a lookup result', () => {
    const set = definePromptFixtures([
      { request: base, fixture: { outcome: 'error', rawError: { status: 429 } } },
    ]);
    const resolved = set.lookup(promptFixtureKey(base)) as unknown as Record<string, unknown>;

    expect(Object.isFrozen(resolved)).toBe(true);
    expect(() => {
      resolved.outcome = 'success';
    }).toThrow(TypeError);
  });

  it.each<[string, unknown]>([
    ['a negative afterChunks', { afterChunks: -1, rawError: { status: 503 } }],
    ['a fractional afterChunks', { afterChunks: 1.5, rawError: { status: 503 } }],
    ['a string afterChunks', { afterChunks: '1', rawError: { status: 503 } }],
    ['a NaN afterChunks', { afterChunks: Number.NaN, rawError: { status: 503 } }],
    ['a missing rawError', { afterChunks: 0 }],
    ['a non-object streamFailure', 'SENTINEL-STREAM-FAILURE'],
    ['a null streamFailure', null],
  ])('rejects %s at build time with a TypeError', (_label, streamFailure) => {
    const error = errorOfSync(() =>
      definePromptFixtures([
        {
          request: base,
          fixture: {
            outcome: 'success',
            text: 'abc',
            usage: { inputTokens: 1, outputTokens: 1 },
            streamFailure,
          } as unknown as MockProviderFixture,
        },
      ]),
    );

    expect(error).toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(ProviderError);
    expect((error as Error).message).not.toContain('SENTINEL-STREAM-FAILURE');
  });

  it('leaves the afterChunks upper bound to the stream, where the chunk count is known', async () => {
    const provider = new MockProviderAdapter({
      chunkSize: 4,
      fixtures: definePromptFixtures([
        {
          request: base,
          fixture: {
            outcome: 'success',
            text: 'abcdefghij',
            usage: { inputTokens: 3, outputTokens: 3 },
            streamFailure: { afterChunks: 9, rawError: { status: 503 } },
          },
        },
      ]),
    });

    const result = await collect(provider.stream(base));

    expect(result.events).toEqual([]);
    expect(result.error).toBeInstanceOf(RangeError);
  });

  it.each<[string, unknown]>([
    ['an empty object', {}],
    [
      'a hand-built lookup that answers every prompt',
      { size: 0, keys: () => [], lookup: () => FIXTURE },
    ],
    ['null', null],
    ['a copy of a built set', { ...definePromptFixtures([{ request: base, fixture: FIXTURE }]) }],
  ])('rejects %s as a fixtures value', (_label, fixtures) => {
    const error = errorOfSync(() => new MockProviderAdapter({ fixtures: fixtures as never }));

    expect(error).toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it('accepts a set made by definePromptFixtures and keeps it frozen', () => {
    const set = definePromptFixtures([{ request: base, fixture: FIXTURE }]);

    expect(Object.isFrozen(set)).toBe(true);
    expect(() => new MockProviderAdapter({ fixtures: set })).not.toThrow();
  });
});

function errorOfSync(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to throw');
}
