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

const verdictSchema = z.object({ decision: z.enum(['approve', 'block']), score: z.number() });

const base: ProviderRequest<unknown> = {
  model: 'review-small',
  messages: [
    { role: 'system', content: 'You review diffs.' },
    { role: 'user', content: 'Is this change safe?' },
  ],
};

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
    const requests: ProviderRequest<unknown>[] = [
      base,
      { ...base, model: 'review-large' },
      { ...base, messages: [...base.messages].reverse() },
      {
        ...base,
        messages: [base.messages[0]!, { role: 'user', content: 'Is this change safe? ' }],
      },
      {
        ...base,
        messages: [base.messages[0]!, { role: 'user', content: 'is this change safe?' }],
      },
      { ...base, messages: [{ role: 'user', content: 'Is this change safe?' }] },
      { ...base, messages: [...base.messages, { role: 'assistant', content: 'Yes.' }] },
      {
        model: base.model,
        messages: [
          { role: 'system', content: 'You review diffs.' },
          { role: 'user', content: 'Is this change safe' },
        ],
      },
      {
        model: base.model,
        messages: [{ role: 'user', content: 'ab' }],
      },
      {
        model: base.model,
        messages: [
          { role: 'user', content: 'a' },
          { role: 'user', content: 'b' },
        ],
      },
      { ...base, maxOutputTokens: 10 },
      { ...base, maxOutputTokens: 20 },
      { ...base, structuredOutput: { name: 'verdict', schema: verdictSchema } },
      { ...base, structuredOutput: { name: 'other', schema: verdictSchema } },
      {
        ...base,
        structuredOutput: { name: 'verdict', schema: z.object({ decision: z.string() }) },
      },
      {
        ...base,
        structuredOutput: {
          name: 'verdict',
          schema: z.object({ score: z.number(), decision: z.enum(['approve', 'block']) }),
        },
      },
      {
        ...base,
        structuredOutput: {
          name: 'verdict',
          schema: z.object({ decision: z.enum(['block', 'approve']), score: z.number() }),
        },
      },
      {
        ...base,
        structuredOutput: {
          name: 'verdict',
          schema: z.object({
            decision: z.enum(['approve', 'block']).nullable(),
            score: z.number(),
          }),
        },
      },
      {
        ...base,
        structuredOutput: {
          name: 'verdict',
          schema: z.object({
            decision: z.enum(['approve', 'block']).optional(),
            score: z.number(),
          }),
        },
      },
      {
        ...base,
        structuredOutput: {
          name: 'verdict',
          schema: z.object({ decision: z.literal('approve'), score: z.number() }),
        },
      },
      {
        ...base,
        structuredOutput: { name: 'verdict', schema: z.array(z.string()) },
      },
    ];

    const keys = requests.map((request) => promptFixtureKey(request));

    expect(new Set(keys).size).toBe(requests.length);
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

    expect(kindOf(errorOf(Promise.resolve().then(() => promptFixtureKey(request))))).toBe(
      'not-provider-error',
    );
    expect(() => promptFixtureKey(request)).toThrow(ProviderError);
  });
});

describe('definePromptFixtures', () => {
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

function errorOfSync(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to throw');
}
