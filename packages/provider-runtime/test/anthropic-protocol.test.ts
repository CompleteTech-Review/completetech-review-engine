import { describe, expect, it } from 'vitest';
import { ProviderError } from '@ctr/core';
import { anthropicProtocol as protocol } from '../src/anthropic-protocol.js';
import type { WireRequest, WireStream } from '../src/protocol.js';

const MODEL = 'claude-sonnet-canonical-fixture';
const REQUEST: WireRequest = {
  model: MODEL,
  messages: [
    { role: 'system', content: 'static one' },
    { role: 'system', content: 'static two' },
    { role: 'user', content: 'question' },
  ],
  maxOutputTokens: 32,
  cacheSystemPrefix: false,
};

function message(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'message',
    role: 'assistant',
    id: 'msg_synthetic_fixture',
    model: MODEL,
    content: [{ type: 'text', text: 'answer' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 8, output_tokens: 2 },
    ...overrides,
  };
}

function event(stream: WireStream, type: string, data: Record<string, unknown> = {}) {
  return stream.accept(type, { type, ...data });
}

function started(usage?: Record<string, unknown>): WireStream {
  const stream = protocol.stream(MODEL);
  event(stream, 'message_start', {
    message: message({
      content: [],
      stop_reason: null,
      usage: usage ?? { input_tokens: 8, output_tokens: 1 },
    }),
  });
  return stream;
}

function contentClosed(): WireStream {
  const stream = started();
  event(stream, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  event(stream, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'answer' } });
  event(stream, 'content_block_stop', { index: 0 });
  return stream;
}

function final(): WireStream {
  const stream = contentClosed();
  event(stream, 'message_delta', {
    delta: { stop_reason: 'end_turn' },
    usage: { output_tokens: 2 },
  });
  return stream;
}

function expectInvalid(operation: () => unknown): void {
  try {
    operation();
    expect.fail('expected protocol rejection');
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({
      provider: 'anthropic',
      kind: 'output_invalid',
      retryable: false,
    });
  }
}

describe('Anthropic request wire profile', () => {
  it('uses the fixed official API endpoint and API-key header/version', () => {
    expect([protocol.origin, protocol.path]).toEqual(['https://api.anthropic.com', '/v1/messages']);
    expect(protocol.headers('test-commercial-api-key')).toEqual({
      'x-api-key': 'test-commercial-api-key',
      'anthropic-version': '2026-10-21',
    });
  });

  it('preserves ordered system prefixes separately from conversation turns', () => {
    const sent = protocol.body(REQUEST, false);
    expect(sent).toEqual({
      model: MODEL,
      max_tokens: 32,
      stream: false,
      system: [
        { type: 'text', text: 'static one' },
        { type: 'text', text: 'static two' },
      ],
      messages: [{ role: 'user', content: 'question' }],
    });
    (sent['messages'] as { content: string }[])[0]!.content = 'changed copy';
    expect(REQUEST.messages[2]!.content).toBe('question');
  });

  it('places an opt-in ephemeral breakpoint only on the last system prefix', () => {
    const sent = protocol.body({ ...REQUEST, cacheSystemPrefix: true }, true);
    expect(sent['stream']).toBe(true);
    expect(sent['system']).toEqual([
      { type: 'text', text: 'static one' },
      { type: 'text', text: 'static two', cache_control: { type: 'ephemeral' } },
    ]);
  });

  it('reuses an ordered cacheable prefix across distinct agent prompts', () => {
    const prefix: WireRequest['messages'] = [
      { role: 'system', content: 'synthetic shared context' },
      { role: 'system', content: 'synthetic shared instructions' },
    ];
    const encode = (prompt: string) =>
      protocol.body(
        {
          ...REQUEST,
          cacheSystemPrefix: true,
          messages: [...prefix, { role: 'user', content: prompt }],
        },
        false,
      );
    const first = encode('synthetic agent one');
    const second = encode('synthetic agent two');

    expect(first['system']).toEqual([
      { type: 'text', text: 'synthetic shared context' },
      { type: 'text', text: 'synthetic shared instructions', cache_control: { type: 'ephemeral' } },
    ]);
    expect(second['system']).toEqual(first['system']);
    expect(first['messages']).toEqual([{ role: 'user', content: 'synthetic agent one' }]);
    expect(second['messages']).toEqual([{ role: 'user', content: 'synthetic agent two' }]);
    expect(encode('synthetic agent one')).toEqual(first);
  });

  it('sends the owned JSON schema in the native structured output format', () => {
    const schema = { type: 'object', properties: { answer: { type: 'boolean' } } };
    expect(protocol.body({ ...REQUEST, jsonSchema: schema }, false)['output_config']).toEqual({
      format: { type: 'json_schema', schema },
    });
  });

  it('omits system and cache control when no system prefix exists', () => {
    const sent = protocol.body(
      { ...REQUEST, messages: [{ role: 'user', content: 'hi' }], cacheSystemPrefix: true },
      false,
    );
    expect(sent).not.toHaveProperty('system');
    expect(sent).not.toHaveProperty('output_config');
  });

  it.each([
    {
      messages: [
        { role: 'user' as const, content: 'first' },
        { role: 'system' as const, content: 'late' },
      ],
    },
    { messages: [{ role: 'system' as const, content: 'only system' }] },
  ])('rejects system reorderings and empty conversation before I/O: %j', ({ messages }) => {
    expect(() => protocol.body({ ...REQUEST, messages }, false)).toThrowError(
      expect.objectContaining({ kind: 'invalid_request' }),
    );
  });
});

describe('Anthropic response wire profile', () => {
  it('returns plain text and aggregate cached+uncached input token counts', () => {
    expect(
      protocol.response(
        message({
          usage: {
            input_tokens: 8,
            cache_creation_input_tokens: 3,
            cache_read_input_tokens: 5,
            output_tokens: 2,
          },
        }),
        MODEL,
      ),
    ).toEqual({
      text: 'answer',
      finishReason: 'stop',
      usage: { inputTokens: 16, outputTokens: 2 },
      cacheUsage: { cacheReadInputTokens: 5, cacheCreationInputTokens: 3 },
    });
  });

  it.each(['end_turn', 'stop_sequence', 'max_tokens'])(
    'normalizes supported stop reason %s',
    (stopReason) => {
      expect(protocol.response(message({ stop_reason: stopReason }), MODEL).finishReason).toBe(
        stopReason === 'max_tokens' ? 'length' : 'stop',
      );
    },
  );

  it('concatenates ordered text blocks without inventing separators', () => {
    expect(
      protocol.response(
        message({
          content: [
            { type: 'text', text: 'a' },
            { type: 'text', text: 'b' },
          ],
        }),
        MODEL,
      ).text,
    ).toBe('ab');
  });

  it.each(
    ['end_turn', 'stop_sequence', 'max_tokens'].flatMap((stopReason) =>
      [1, 2].map((count) => ({ stopReason, count })),
    ),
  )('rejects $stopReason responses with $count empty blocks', ({ stopReason, count }) => {
    expectInvalid(() =>
      protocol.response(
        message({
          stop_reason: stopReason,
          content: Array.from({ length: count }, () => ({ type: 'text', text: '' })),
        }),
        MODEL,
      ),
    );
  });

  it('preserves refusal classification with empty text blocks', () => {
    expect(() =>
      protocol.response(
        message({ stop_reason: 'refusal', content: [{ type: 'text', text: '' }] }),
        MODEL,
      ),
    ).toThrowError(expect.objectContaining({ kind: 'content_filtered' }));
  });

  it('classifies provider refusal as filtered rather than a completed empty answer', () => {
    expect(() =>
      protocol.response(message({ stop_reason: 'refusal', content: [] }), MODEL),
    ).toThrowError(expect.objectContaining({ kind: 'content_filtered' }));
  });

  it.each([
    { model: 'different-serving-model' },
    { id: '' },
    { id: 'x'.repeat(257) },
    { type: 'unrecognized' },
    { role: 'user' },
    { content: [] },
    { content: [{ type: 'tool_use', text: 'not a textual reply' }] },
    { content: [{ type: 'thinking', thinking: 'not public text' }] },
    { content: [{ type: 'text', text: 4 }] },
    { stop_reason: 'tool_use' },
    { stop_reason: 'pause_turn' },
    { stop_reason: null },
    { usage: { input_tokens: -1, output_tokens: 2 } },
    { usage: { input_tokens: 8, output_tokens: 0.5 } },
    { usage: { input_tokens: 8, output_tokens: 2, cache_read_input_tokens: null } },
    {
      usage: {
        input_tokens: Number.MAX_SAFE_INTEGER,
        output_tokens: 2,
        cache_creation_input_tokens: 1,
      },
    },
  ])('rejects malformed/unsupported provider success: %j', (override) => {
    expectInvalid(() => protocol.response(message(override), MODEL));
  });
});

describe('Anthropic stream lifecycle', () => {
  it('emits text from block starts/deltas but completes only at message_stop', () => {
    const stream = started();
    expect(
      event(stream, 'content_block_start', {
        index: 0,
        content_block: { type: 'text', text: 'a' },
      }),
    ).toEqual({ text: 'a' });
    expect(
      event(stream, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'b' } }),
    ).toEqual({ text: 'b' });
    event(stream, 'content_block_stop', { index: 0 });
    expect(
      event(stream, 'message_delta', {
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 2 },
      }),
    ).toEqual({});
    expect(event(stream, 'message_stop')).toEqual({
      completed: { text: 'ab', finishReason: 'stop', usage: { inputTokens: 8, outputTokens: 2 } },
    });
    expect(() => stream.finish()).not.toThrow();
  });

  it('supports sequential text blocks and monotonic cumulative token updates', () => {
    const stream = contentClosed();
    event(stream, 'content_block_start', {
      index: 1,
      content_block: { type: 'text', text: ' two' },
    });
    event(stream, 'content_block_stop', { index: 1 });
    event(stream, 'message_delta', {
      delta: { stop_reason: null },
      usage: { output_tokens: 2, input_tokens: 9, cache_creation_input_tokens: 3 },
    });
    event(stream, 'message_delta', {
      delta: { stop_reason: 'max_tokens' },
      usage: { output_tokens: 4 },
    });
    expect(event(stream, 'message_stop')['completed']).toEqual({
      text: 'answer two',
      finishReason: 'length',
      usage: { inputTokens: 12, outputTokens: 4 },
      cacheUsage: { cacheCreationInputTokens: 3 },
    });
  });

  it('handles informational events without silently accepting new semantic block kinds', () => {
    const stream = protocol.stream(MODEL);
    expect(event(stream, 'ping')).toEqual({});
    expect(event(stream, 'future_information', { note: 'ignored metadata' })).toEqual({});
    expectInvalid(() => stream.finish());
    const text = started();
    expectInvalid(() =>
      event(text, 'content_block_start', {
        index: 0,
        content_block: { type: 'new_tool_type', text: '' },
      }),
    );
  });

  it.each(['initial', 'started', 'open block', 'closed block', 'final delta'])(
    'rejects truncation at %s',
    (stage) => {
      const stream =
        stage === 'initial'
          ? protocol.stream(MODEL)
          : stage === 'final delta'
            ? final()
            : stage === 'closed block'
              ? contentClosed()
              : started();
      if (stage === 'open block')
        event(stream, 'content_block_start', {
          index: 0,
          content_block: { type: 'text', text: '' },
        });
      expectInvalid(() => stream.finish());
    },
  );

  it('requires the canonical requested model in message_start', () => {
    const stream = protocol.stream(MODEL);
    expectInvalid(() =>
      event(stream, 'message_start', {
        message: message({ model: 'different-model', content: [], stop_reason: null }),
      }),
    );
  });

  it('rejects event/data type mismatches', () => {
    expectInvalid(() => protocol.stream(MODEL).accept('message_start', { type: 'ping' }));
  });

  it.each([
    ['message_stop', {}],
    ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'x' } }],
    ['message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }],
  ])('rejects %s before message_start', (type, data) => {
    expectInvalid(() =>
      event(protocol.stream(MODEL), type as string, data as Record<string, unknown>),
    );
  });

  it('rejects duplicate starts, skipped/overlapping blocks and invalid delta indexes/types', () => {
    expectInvalid(() =>
      event(started(), 'message_start', { message: message({ content: [], stop_reason: null }) }),
    );
    expectInvalid(() =>
      event(started(), 'content_block_start', {
        index: 1,
        content_block: { type: 'text', text: '' },
      }),
    );
    const open = started();
    event(open, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    expectInvalid(() =>
      event(open, 'content_block_start', { index: 1, content_block: { type: 'text', text: '' } }),
    );
    expectInvalid(() =>
      event(open, 'content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'x' } }),
    );
    expectInvalid(() =>
      event(open, 'content_block_delta', {
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{}' },
      }),
    );
    expectInvalid(() => event(open, 'content_block_stop', { index: 1 }));
    expectInvalid(() =>
      event(open, 'message_delta', {
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 2 },
      }),
    );
  });

  it('rejects a final reason without content and decreasing/invalid cumulative usage', () => {
    expectInvalid(() =>
      event(started(), 'message_delta', {
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 2 },
      }),
    );
    expectInvalid(() =>
      event(contentClosed(), 'message_delta', {
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 0 },
      }),
    );
    expectInvalid(() =>
      event(contentClosed(), 'message_delta', {
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 2, input_tokens: 1 },
      }),
    );
    expectInvalid(() =>
      event(contentClosed(), 'message_delta', {
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: -1 },
      }),
    );
    expectInvalid(() =>
      event(contentClosed(), 'message_delta', {
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 2, cache_read_input_tokens: -1 },
      }),
    );
  });

  it('rejects content resuming after a message_delta even before the final stop reason', () => {
    const stream = contentClosed();
    event(stream, 'message_delta', {
      delta: { stop_reason: null },
      usage: { output_tokens: 2 },
    });
    expectInvalid(() =>
      event(stream, 'content_block_start', {
        index: 1,
        content_block: { type: 'text', text: 'late content' },
      }),
    );
  });

  it('rejects any frame after a valid stop and never completes twice', () => {
    const stream = final();
    event(stream, 'message_stop');
    expectInvalid(() => event(stream, 'message_stop'));
    expectInvalid(() => event(stream, 'ping'));
  });

  it.each([
    ['overloaded_error', 'unavailable'],
    ['rate_limit_error', 'rate_limited'],
    ['billing_error', 'quota_exhausted'],
    ['authentication_error', 'authentication'],
    ['unknown_vendor_error', 'unknown'],
  ])('classifies stream error %s without retaining raw error text', (type, expected) => {
    const stream = contentClosed();
    try {
      event(stream, 'error', { error: { type, message: 'raw secret and prompt sentinel' } });
      expect.fail('expected error');
    } catch (error) {
      expect(error).toMatchObject({ provider: 'anthropic', kind: expected });
      expect(String(error)).not.toContain('sentinel');
      expect(JSON.stringify(error)).not.toContain('sentinel');
    }
    expectInvalid(() => stream.finish());
  });

  it('classifies stream refusal as a final failure without completion', () => {
    expect(() =>
      event(contentClosed(), 'message_delta', {
        delta: { stop_reason: 'refusal' },
        usage: { output_tokens: 2 },
      }),
    ).toThrowError(expect.objectContaining({ kind: 'content_filtered' }));
  });

  it('keeps the structured spend-cap discriminator when represented in an SSE error', () => {
    expect(() =>
      event(started(), 'error', {
        error: {
          type: 'rate_limit_error',
          details: { error_code: 'enforced_spend_limit_reached' },
          message: 'synthetic-private-spend-diagnostic',
        },
      }),
    ).toThrowError(
      expect.objectContaining({ kind: 'quota_exhausted', retryable: false, statusCode: undefined }),
    );
  });

  it('classifies upfront stream refusal with no content as filtered', () => {
    expect(() =>
      event(started(), 'message_delta', {
        delta: { stop_reason: 'refusal' },
        usage: { output_tokens: 1 },
      }),
    ).toThrowError(expect.objectContaining({ kind: 'content_filtered' }));
  });

  it.each(['end_turn', 'stop_sequence', 'max_tokens'])(
    'rejects %s completion after only empty text blocks',
    (stopReason) => {
      const stream = started();
      for (const index of [0, 1]) {
        event(stream, 'content_block_start', {
          index,
          content_block: { type: 'text', text: '' },
        });
        event(stream, 'content_block_delta', {
          index,
          delta: { type: 'text_delta', text: '' },
        });
        event(stream, 'content_block_stop', { index });
      }
      expectInvalid(() =>
        event(stream, 'message_delta', {
          delta: { stop_reason: stopReason },
          usage: { output_tokens: 1 },
        }),
      );
    },
  );

  it('still rejects a successful stream stop with no content', () => {
    expectInvalid(() =>
      event(started(), 'message_delta', {
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 1 },
      }),
    );
  });
});

describe('review regression: terminal delta ownership', () => {
  it.each([null, 'end_turn', 'max_tokens', 'refusal'])(
    'rejects any later semantic delta (%s)',
    (stopReason) => {
      const stream = final();
      expectInvalid(() =>
        event(stream, 'message_delta', {
          delta: { stop_reason: stopReason },
          usage: { output_tokens: 3 },
        }),
      );
    },
  );

  it('preserves repeated nonterminal updates before the unique terminal delta', () => {
    const stream = contentClosed();
    for (const outputTokens of [2, 3])
      event(stream, 'message_delta', {
        delta: { stop_reason: null },
        usage: { output_tokens: outputTokens },
      });
    event(stream, 'message_delta', {
      delta: { stop_reason: 'end_turn' },
      usage: { output_tokens: 4 },
    });
    expect(event(stream, 'ping')).toEqual({});
    expect(event(stream, 'message_stop').completed?.usage).toEqual({
      inputTokens: 8,
      outputTokens: 4,
    });
    expect(() => stream.finish()).not.toThrow();
  });
});
