import { describe, expect, it } from 'vitest';
import { anthropicProtocol } from '../src/anthropic-protocol.js';
import {
  response as decodeOpenAIResponse,
  streamState as openAIStreamState,
} from '../src/openai-protocol.js';
import type { WireResult, WireStream } from '../src/protocol.js';
import {
  reduceRunCacheObservations,
  type RunCacheObservation,
} from '../src/run-cache-observations.js';

const ANTHROPIC_MODEL = 'claude-sonnet-canonical-fixture';
const OPENAI_MODEL = 'synthetic-openai-canonical-fixture';

function anthropicResponse(id: string, cache: Record<string, unknown> = {}) {
  return anthropicProtocol.response(
    {
      type: 'message',
      role: 'assistant',
      id,
      model: ANTHROPIC_MODEL,
      content: [{ type: 'text', text: 'answer' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 4, ...cache },
    },
    ANTHROPIC_MODEL,
  );
}

function anthropicStream(id: string, cache: Record<string, unknown>): WireResult {
  const stream = anthropicProtocol.stream(ANTHROPIC_MODEL);
  stream.accept('message_start', {
    type: 'message_start',
    message: {
      type: 'message',
      role: 'assistant',
      id,
      model: ANTHROPIC_MODEL,
      content: [],
      stop_reason: null,
      usage: { input_tokens: 10, output_tokens: 0, ...cache },
    },
  });
  stream.accept('content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: 'answer' },
  });
  stream.accept('content_block_stop', { type: 'content_block_stop', index: 0 });
  stream.accept('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn' },
    usage: { output_tokens: 4 },
  });
  const completed = stream.accept('message_stop', { type: 'message_stop' }).completed;
  stream.finish();
  if (!completed) throw new Error('expected completed Anthropic stream');
  return completed;
}

function openAIResponse(id: string): WireResult {
  return decodeOpenAIResponse(
    {
      id,
      object: 'response',
      model: OPENAI_MODEL,
      status: 'completed',
      error: null,
      incomplete_details: null,
      output: [
        {
          id: `${id}_item`,
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'answer', annotations: [] }],
        },
      ],
      usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16 },
    },
    OPENAI_MODEL,
    64,
  );
}

function openAIStream(id: string): WireResult {
  const stream = openAIStreamState(OPENAI_MODEL, 64);
  const itemId = `${id}_item`;
  const part = { type: 'output_text', text: 'answer', annotations: [] };
  const initial = {
    id,
    object: 'response',
    model: OPENAI_MODEL,
    status: 'in_progress',
    error: null,
    incomplete_details: null,
    output: [],
    usage: null,
  };
  const events: Array<[string, Record<string, unknown>]> = [
    ['response.created', { response: initial }],
    ['response.in_progress', { response: initial }],
    [
      'response.output_item.added',
      {
        output_index: 0,
        item: {
          id: itemId,
          type: 'message',
          role: 'assistant',
          status: 'in_progress',
          content: [],
        },
      },
    ],
    [
      'response.content_part.added',
      { item_id: itemId, output_index: 0, content_index: 0, part: { ...part, text: '' } },
    ],
    [
      'response.output_text.delta',
      { item_id: itemId, output_index: 0, content_index: 0, delta: 'answer' },
    ],
    [
      'response.output_text.done',
      { item_id: itemId, output_index: 0, content_index: 0, text: 'answer' },
    ],
    ['response.content_part.done', { item_id: itemId, output_index: 0, content_index: 0, part }],
    [
      'response.output_item.done',
      {
        output_index: 0,
        item: {
          id: itemId,
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [part],
        },
      },
    ],
    [
      'response.completed',
      {
        response: {
          ...initial,
          status: 'completed',
          incomplete_details: null,
          output: [
            {
              id: itemId,
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [part],
            },
          ],
          usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16 },
        },
      },
    ],
  ];
  events.forEach(([type, data], sequence_number) =>
    stream.accept(type, { type, sequence_number, ...data }),
  );
  return stream.finish();
}

function observation(runId: string, invocationId: string, result: WireResult): RunCacheObservation {
  return {
    runId,
    invocationId,
    usage: result.usage,
    ...(result.cacheUsage === undefined ? {} : { cacheUsage: result.cacheUsage }),
  };
}

describe('mixed provider run cache replay', () => {
  it('reduces only final OpenAI and Anthropic response and stream usage across a provider change', () => {
    const a = observation('run-a', 'shared-label', openAIResponse('resp-a'));
    const b = observation(
      'run-a',
      'anthropic-zero',
      anthropicResponse('msg-zero', { cache_read_input_tokens: 0 }),
    );
    const c = observation(
      'run-a',
      'anthropic-hit',
      anthropicStream('msg-hit', { cache_read_input_tokens: 6, cache_creation_input_tokens: 2 }),
    );
    const d = observation('run-a', 'openai-stream', openAIStream('resp-stream'));
    const replay = { ...c, usage: { ...c.usage }, cacheUsage: { ...c.cacheUsage } };
    const otherRunSameLabel = observation(
      'run-b',
      'shared-label',
      anthropicResponse('msg-other-run', { cache_read_input_tokens: 3 }),
    );

    const runA = reduceRunCacheObservations([a, b, c, d, replay]);
    const runB = reduceRunCacheObservations([otherRunSameLabel]);

    expect(runA).toEqual({
      runId: 'run-a',
      invocationCount: 4,
      replayedCount: 1,
      inputTokens: 12 + 10 + 18 + 12,
      outputTokens: 16,
      cacheReadInputTokens: 6,
      cacheCreationInputTokens: 2,
      positiveCacheReadCount: 1,
      zeroCacheReadCount: 1,
      unreportedCacheReadCount: 2,
      reportedCacheCreationCount: 1,
      unreportedCacheCreationCount: 3,
    });
    expect(runB.runId).toBe('run-b');
    expect(runB.invocationCount).toBe(1);
    expect(runB.cacheReadInputTokens).toBe(3);
    expect(() =>
      reduceRunCacheObservations([a, { ...a, usage: { inputTokens: 13, outputTokens: 4 } }]),
    ).toThrowError(/conflicting observation/);
  });

  it('does not turn intermediate or failed streams into completed observations', () => {
    const stream: WireStream = anthropicProtocol.stream(ANTHROPIC_MODEL);
    stream.accept('message_start', {
      type: 'message_start',
      message: {
        type: 'message',
        role: 'assistant',
        id: 'msg-partial',
        model: ANTHROPIC_MODEL,
        content: [],
        stop_reason: null,
        usage: { input_tokens: 10, output_tokens: 0, cache_read_input_tokens: 9 },
      },
    });
    stream.accept('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: 'unfinished' },
    });
    expect(
      stream.accept('content_block_stop', { type: 'content_block_stop', index: 0 }).completed,
    ).toBeUndefined();
    expect(() => stream.finish()).toThrow();

    const failed: RunCacheObservation[] = [];
    expect(failed).toEqual([]);
    expect(reduceRunCacheObservations(failed).invocationCount).toBe(0);
    const errored: WireStream = anthropicProtocol.stream(ANTHROPIC_MODEL);
    expect(() =>
      errored.accept('error', { type: 'error', error: { type: 'api_error' } }),
    ).toThrow();
    expect(reduceRunCacheObservations(failed).cacheReadInputTokens).toBe(0);
  });
});
