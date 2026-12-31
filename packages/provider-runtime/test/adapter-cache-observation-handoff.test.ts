import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AnthropicProviderAdapter } from '../src/anthropic.js';
import { createRunCacheObservationHandoff } from '../src/cache-observation-handoff.js';
import { reduceRunCacheObservations } from '../src/run-cache-observations.js';

const MODEL = 'claude-sonnet-4-6';
const request = {
  model: MODEL,
  messages: [{ role: 'user' as const, content: 'offline fixture' }],
  maxOutputTokens: 32,
};
const adapter = () =>
  new AnthropicProviderAdapter({
    apiKey: 'synthetic-commercial-api-key',
    authorize: async () => {},
  });
const message = (usage: Record<string, unknown>, text = 'answer') => ({
  type: 'message',
  role: 'assistant',
  id: 'msg_fixture',
  model: MODEL,
  content: [{ type: 'text', text }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage,
});
const sse = (type: string, data: Record<string, unknown>) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const jsonResponse = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json' },
  });

afterEach(() => vi.unstubAllGlobals());

describe('Anthropic per-call cache observation handoff', () => {
  it('captures final invoke counters and reducer deduplicates retries', async () => {
    vi.stubGlobal('fetch', async () =>
      jsonResponse(
        message({
          input_tokens: 10,
          output_tokens: 4,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 3,
        }),
      ),
    );
    const handoff = createRunCacheObservationHandoff('run_a', 'inv_a');
    const result = await adapter().invoke(request, { runCacheObservation: handoff });
    expect(result).not.toHaveProperty('cacheUsage');
    expect(handoff.observations).toEqual([
      {
        runId: 'run_a',
        invocationId: 'inv_a',
        usage: { inputTokens: 13, outputTokens: 4 },
        cacheUsage: { cacheReadInputTokens: 0, cacheCreationInputTokens: 3 },
      },
    ]);
    expect(
      reduceRunCacheObservations([...handoff.observations, ...handoff.observations]),
    ).toMatchObject({
      invocationCount: 1,
      replayedCount: 1,
      inputTokens: 13,
      outputTokens: 4,
      zeroCacheReadCount: 1,
      cacheCreationInputTokens: 3,
    });
  });

  it('captures cumulative stream usage after successful completion', async () => {
    const body =
      sse('message_start', {
        message: {
          ...message({ input_tokens: 10, output_tokens: 0, cache_read_input_tokens: 2 }, ''),
          content: [],
          stop_reason: null,
        },
      }) +
      sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
      sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'answer' } }) +
      sse('content_block_stop', { index: 0 }) +
      sse('message_delta', {
        delta: { stop_reason: 'end_turn' },
        usage: {
          output_tokens: 4,
          cache_read_input_tokens: 5,
          cache_creation_input_tokens: 1,
        },
      }) +
      sse('message_stop', {});
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(body, {
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    const handoff = createRunCacheObservationHandoff('run_stream', 'inv_stream');
    const events = [];
    for await (const event of adapter().stream(request, { runCacheObservation: handoff })) {
      events.push(event);
    }
    expect(events.at(-1)).toMatchObject({
      type: 'completed',
      usage: { inputTokens: 16, outputTokens: 4 },
    });
    expect(handoff.observations[0]?.cacheUsage).toEqual({
      cacheReadInputTokens: 5,
      cacheCreationInputTokens: 1,
    });
  });

  it('does not record cancelled streams or malformed completions', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  sse('message_start', {
                    message: {
                      ...message({ input_tokens: 10, output_tokens: 0 }, ''),
                      content: [],
                      stop_reason: null,
                    },
                  }) +
                    sse('content_block_start', {
                      index: 0,
                      content_block: { type: 'text', text: '' },
                    }) +
                    sse('content_block_delta', {
                      index: 0,
                      delta: { type: 'text_delta', text: 'partial' },
                    }),
                ),
              );
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    const cancelled = createRunCacheObservationHandoff('run_x', 'inv_cancel');
    const controller = new AbortController();
    const iterator = adapter().stream(request, {
      signal: controller.signal,
      runCacheObservation: cancelled,
    });
    await iterator.next();
    controller.abort();
    await expect(iterator.next()).rejects.toBeDefined();
    expect(cancelled.observations).toEqual([]);

    vi.stubGlobal('fetch', async () =>
      jsonResponse(
        message({
          input_tokens: -1,
          output_tokens: 4,
          cache_read_input_tokens: 2,
        }),
      ),
    );
    const malformed = createRunCacheObservationHandoff('run_x', 'inv_bad');
    await expect(
      adapter().invoke(request, { runCacheObservation: malformed }),
    ).rejects.toBeDefined();
    expect(malformed.observations).toEqual([]);

    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(sse('message_stop', {}), {
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    const malformedStream = createRunCacheObservationHandoff('run_x', 'inv_bad_stream');
    const events = adapter().stream(request, { runCacheObservation: malformedStream });
    await expect(async () => {
      for await (const _event of events) {
        /* consume to malformed completion */
      }
    }).rejects.toBeDefined();
    expect(malformedStream.observations).toEqual([]);
  });

  it('does not record when structured parsing fails, and isolates overlap', async () => {
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { messages: unknown[] };
      const text = JSON.stringify(body.messages).includes('structured') ? '{' : 'ok';
      return jsonResponse(message({ input_tokens: 4, output_tokens: 1 }, text));
    });
    const schema = z.object({ ok: z.boolean() });
    const failed = createRunCacheObservationHandoff('run_struct', 'inv_fail');
    await expect(
      adapter().invoke(
        { ...request, structuredOutput: { name: 'result', schema } },
        {
          runCacheObservation: failed,
        },
      ),
    ).rejects.toBeDefined();
    expect(failed.observations).toEqual([]);

    const first = createRunCacheObservationHandoff('run_overlap', 'inv_first');
    const second = createRunCacheObservationHandoff('run_overlap', 'inv_second');
    await Promise.all([
      adapter().invoke(request, { runCacheObservation: first }),
      adapter().invoke(request, { runCacheObservation: second }),
    ]);
    expect(first.observations.map((item) => item.invocationId)).toEqual(['inv_first']);
    expect(second.observations.map((item) => item.invocationId)).toEqual(['inv_second']);
  });
});
