import { describe, expect, it } from 'vitest';
import { anthropicProtocol } from '../src/anthropic-protocol.js';
import type { WireStream } from '../src/protocol.js';

const MODEL = 'claude-sonnet-canonical-fixture';

function response(usage: Record<string, unknown>) {
  return anthropicProtocol.response(
    {
      type: 'message',
      role: 'assistant',
      id: 'msg_cache_usage_fixture',
      model: MODEL,
      content: [{ type: 'text', text: 'answer' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 8, output_tokens: 2, ...usage },
    },
    MODEL,
  );
}

function event(stream: WireStream, type: string, data: Record<string, unknown> = {}) {
  return stream.accept(type, { type, ...data });
}

function streaming(usage: Record<string, unknown>): WireStream {
  const stream = anthropicProtocol.stream(MODEL);
  event(stream, 'message_start', {
    message: {
      type: 'message',
      role: 'assistant',
      id: 'msg_cache_usage_fixture',
      model: MODEL,
      content: [],
      stop_reason: null,
      usage: { input_tokens: 8, output_tokens: 0, ...usage },
    },
  });
  event(stream, 'content_block_start', {
    index: 0,
    content_block: { type: 'text', text: 'answer' },
  });
  event(stream, 'content_block_stop', { index: 0 });
  return stream;
}

function complete(stream: WireStream) {
  event(stream, 'message_delta', {
    delta: { stop_reason: 'end_turn' },
    usage: { output_tokens: 2 },
  });
  return event(stream, 'message_stop').completed;
}

describe('Anthropic cache usage observations', () => {
  it('retains cache reads and creation counts while preserving aggregate usage', () => {
    expect(response({ cache_read_input_tokens: 5, cache_creation_input_tokens: 3 })).toEqual({
      text: 'answer',
      finishReason: 'stop',
      usage: { inputTokens: 16, outputTokens: 2 },
      cacheUsage: { cacheReadInputTokens: 5, cacheCreationInputTokens: 3 },
    });
  });

  it('retains creation only and distinguishes absent fields from reported zero', () => {
    expect(response({ cache_creation_input_tokens: 3 }).cacheUsage).toEqual({
      cacheCreationInputTokens: 3,
    });
    expect(response({ cache_read_input_tokens: 0 }).cacheUsage).toEqual({
      cacheReadInputTokens: 0,
    });
    expect(response({}).cacheUsage).toBeUndefined();
  });

  it('retains partial cumulative stream updates and repeated counts', () => {
    const stream = streaming({ cache_read_input_tokens: 0 });
    event(stream, 'message_delta', {
      delta: { stop_reason: null },
      usage: { output_tokens: 1, cache_read_input_tokens: 4 },
    });
    event(stream, 'message_delta', {
      delta: { stop_reason: null },
      usage: { output_tokens: 1, cache_read_input_tokens: 4, cache_creation_input_tokens: 2 },
    });
    event(stream, 'message_delta', {
      delta: { stop_reason: null },
      usage: { output_tokens: 1, cache_creation_input_tokens: 2 },
    });
    expect(complete(stream)).toEqual({
      text: 'answer',
      finishReason: 'stop',
      usage: { inputTokens: 14, outputTokens: 2 },
      cacheUsage: { cacheReadInputTokens: 4, cacheCreationInputTokens: 2 },
    });
  });

  it.each([
    { cache_read_input_tokens: -1 },
    { cache_creation_input_tokens: 1.5 },
    { cache_creation_input_tokens: Number.MAX_SAFE_INTEGER },
  ])('rejects invalid or overflowing component counts: %j', (usage) => {
    expect(() => response(usage)).toThrow();
  });

  it('rejects decreasing cumulative cache component counts', () => {
    const stream = streaming({ cache_read_input_tokens: 4 });
    event(stream, 'message_delta', {
      delta: { stop_reason: null },
      usage: { output_tokens: 1, cache_read_input_tokens: 5 },
    });
    expect(() =>
      event(stream, 'message_delta', {
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 2, cache_read_input_tokens: 4 },
      }),
    ).toThrow();
  });
});
