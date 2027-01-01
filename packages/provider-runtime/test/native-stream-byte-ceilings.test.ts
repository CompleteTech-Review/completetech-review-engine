import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderError, type ProviderStreamEvent } from '@ctr/core';
import { AnthropicProviderAdapter, OpenAIProviderAdapter } from '../src/index.js';

const EVENT_LIMIT = 262_144;
const RESPONSE_LIMIT = 2_097_152;
const usage = { inputTokens: 17, outputTokens: 29 };
const request = {
  model: 'synthetic-owned-model',
  messages: [{ role: 'user' as const, content: 'Synthetic byte ceiling prompt.' }],
  maxOutputTokens: 128,
};
type Frame = { event: string; data: Record<string, unknown> };
type Provider = 'anthropic' | 'openai';
const requestFor = (provider: Provider) => ({
  ...request,
  model: provider === 'anthropic' ? 'claude-sonnet-4-6' : request.model,
});

function framesFor(provider: Provider): Frame[] {
  if (provider === 'anthropic') {
    return [
      {
        event: 'message_start',
        data: {
          type: 'message_start',
          message: {
            id: 'msg_owned',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-4-6',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: usage.inputTokens, output_tokens: 0 },
          },
        },
      },
      {
        event: 'content_block_start',
        data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      },
      ...['café ', '中文 ', '🧪', ' ok'].map((text) => ({
        event: 'content_block_delta',
        data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      })),
      { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
      {
        event: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: usage.outputTokens },
        },
      },
      { event: 'message_stop', data: { type: 'message_stop' } },
    ];
  }
  const part = { type: 'output_text', text: 'café 中文 🧪 ok', annotations: [] };
  const item = {
    id: 'msg_owned',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [part],
  };
  const response = (
    status: string,
    output: unknown[],
    rawUsage: Record<string, number> | null,
  ) => ({
    id: 'resp_owned',
    object: 'response',
    model: request.model,
    status,
    error: null,
    incomplete_details: null,
    output,
    usage: rawUsage,
  });
  const index = { item_id: 'msg_owned', output_index: 0, content_index: 0 };
  const payloads: Array<Record<string, unknown>> = [
    { type: 'response.created', response: response('in_progress', [], null) },
    { type: 'response.in_progress', response: response('in_progress', [], null) },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item, status: 'in_progress', content: [] },
    },
    { type: 'response.content_part.added', ...index, part: { ...part, text: '' } },
    { type: 'response.output_text.delta', ...index, delta: 'café 中文 🧪 ok' },
    { type: 'response.output_text.done', ...index, text: part.text },
    { type: 'response.content_part.done', ...index, part },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: response('completed', [item], {
        input_tokens: 17,
        output_tokens: 29,
        total_tokens: 46,
      }),
    },
  ];
  return payloads.map((data, sequence_number) => ({
    event: String(data.type),
    data: { ...data, sequence_number },
  }));
}

function encode(frame: Frame): Buffer {
  return Buffer.from(
    `event: ${frame.event}\r\ndata: ${JSON.stringify(frame.data)}\r\n\r\n`,
    'utf8',
  );
}

function encodeStream(frames: readonly Frame[]): Buffer {
  return Buffer.concat(frames.map(encode));
}

function paddedFrame(frame: Frame, targetBytes: number): Buffer {
  const base = encode(frame);
  const paddingBytes = targetBytes - base.byteLength - 4;
  if (paddingBytes < 0) throw new Error('Frame exceeds requested byte target');
  // Include a multibyte comment prefix and text while retaining an exact UTF-8 byte count.
  const multibyte = Math.floor(paddingBytes / 3);
  const remainder = paddingBytes % 3;
  const comment = Buffer.from(`: ${'界'.repeat(multibyte)}${'x'.repeat(remainder)}\r\n`, 'utf8');
  return Buffer.concat([
    base.subarray(0, base.byteLength - 2),
    comment,
    base.subarray(base.byteLength - 2),
  ]);
}

function makeAdapter(provider: Provider, authorize: (signal: AbortSignal) => Promise<void>) {
  return provider === 'anthropic'
    ? new AnthropicProviderAdapter({ apiKey: 'synthetic-commercial-api-key', authorize })
    : new OpenAIProviderAdapter({ apiKey: 'synthetic-owned-key', model: request.model, authorize });
}

function stubTransport(bytes: readonly Uint8Array[], options: { close?: boolean } = {}) {
  const cancel = vi.fn();
  const fetchMock = vi.fn<typeof globalThis.fetch>(
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of bytes) controller.enqueue(chunk);
            if (options.close ?? true) controller.close();
          },
          cancel,
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return { cancel, fetchMock };
}

async function collect(provider: Provider) {
  const events: ProviderStreamEvent[] = [];
  let error: unknown;
  try {
    for await (const event of makeAdapter(provider, async () => {}).stream(requestFor(provider)))
      events.push(event);
  } catch (caught) {
    error = caught;
  }
  return { events, error };
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('outbound fetch forbidden');
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('native stream byte ceilings (offline fake fetch)', () => {
  describe.each(['anthropic', 'openai'] as const)('%s', (provider) => {
    it('accepts an SSE event exactly at the byte ceiling and rejects one byte over', async () => {
      const [first, ...rest] = framesFor(provider);
      const exact = paddedFrame(first!, EVENT_LIMIT);
      expect(exact.byteLength).toBe(EVENT_LIMIT);
      const wholeFrameBytes = Buffer.concat([exact, encodeStream(rest)]);
      stubTransport([wholeFrameBytes]);
      const wholeFrameResult = await collect(provider);
      expect(wholeFrameResult.error).toBeUndefined();

      const multibyte = Buffer.from('界');
      const commentOffset = exact.indexOf(multibyte);
      const crlfOffset = exact.indexOf(Buffer.from('\r\n'), commentOffset);
      const exactChunks = [
        exact.subarray(0, commentOffset + 1),
        exact.subarray(commentOffset + 1, crlfOffset + 1),
        exact.subarray(crlfOffset + 1),
        encodeStream(rest),
      ];
      const exactTransport = stubTransport(exactChunks);
      const accepted = await collect(provider);
      expect(accepted.error).toBeUndefined();
      expect(accepted.events).toEqual(wholeFrameResult.events);
      expect(accepted.events.at(-1)?.type).toBe('completed');
      expect(exactTransport.fetchMock).toHaveBeenCalledTimes(1);

      const over = paddedFrame(first!, EVENT_LIMIT + 1);
      expect(over.byteLength).toBe(EVENT_LIMIT + 1);
      const failedTransport = stubTransport([over], { close: false });
      let signal: AbortSignal | undefined;
      const events: ProviderStreamEvent[] = [];
      let error: unknown;
      try {
        for await (const event of makeAdapter(provider, async (admitted) => {
          signal = admitted;
        }).stream(requestFor(provider)))
          events.push(event);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ kind: 'output_invalid', provider });
      expect(events.some((event) => event.type === 'completed')).toBe(false);
      expect(String(error)).not.toContain('界');
      expect(signal?.aborted).toBe(true);
      expect(failedTransport.cancel).toHaveBeenCalledTimes(1);

      stubTransport([encodeStream(framesFor(provider))]);
      const recovered = await collect(provider);
      expect(recovered.error).toBeUndefined();
      expect(recovered.events.at(-1)?.type).toBe('completed');
    });

    it('accepts the cumulative ceiling and rejects multiple legal events over it', async () => {
      const baseFrames = framesFor(provider);
      const frameTarget = Math.floor(RESPONSE_LIMIT / baseFrames.length);
      const padded = baseFrames.map((frame) => paddedFrame(frame, frameTarget));
      const exactBytes = Buffer.concat([
        ...padded.slice(0, -1),
        paddedFrame(baseFrames.at(-1)!, RESPONSE_LIMIT - frameTarget * (baseFrames.length - 1)),
      ]);
      expect(exactBytes.byteLength).toBe(RESPONSE_LIMIT);
      stubTransport([exactBytes]);
      const exactResult = await collect(provider);
      expect(exactResult.error).toBeUndefined();
      expect(exactResult.events.at(-1)?.type).toBe('completed');

      const individuallyLegal = baseFrames.map((frame) =>
        paddedFrame(frame, Math.floor(EVENT_LIMIT * 0.9)),
      );
      expect(individuallyLegal.every((frame) => frame.byteLength < EVENT_LIMIT)).toBe(true);
      const overBytes = Buffer.concat(individuallyLegal);
      expect(overBytes.byteLength).toBeGreaterThan(RESPONSE_LIMIT);
      const transport = stubTransport([overBytes], { close: false });
      let signal: AbortSignal | undefined;
      const events: ProviderStreamEvent[] = [];
      let error: unknown;
      try {
        for await (const event of makeAdapter(provider, async (admitted) => {
          signal = admitted;
        }).stream(requestFor(provider)))
          events.push(event);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ kind: 'output_invalid', provider });
      expect(events.some((event) => event.type === 'completed')).toBe(false);
      expect(signal?.aborted).toBe(true);
      expect(transport.cancel).toHaveBeenCalledTimes(1);
    });
  });
});
