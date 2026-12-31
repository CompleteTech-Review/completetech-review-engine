import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ProviderError,
  type ProviderStreamEvent,
  type ProviderStreamRequest,
  type ProviderUsage,
} from '@ctr/core';
import { AnthropicProviderAdapter, OpenAIProviderAdapter } from '../src/index.js';

// Offline conformance suite exercising AnthropicProviderAdapter and
// OpenAIProviderAdapter streaming over the existing fetch/ReadableStream
// transport seam with deterministic byte chunking and synthetic credentials.
type ProviderName = 'anthropic' | 'openai';

interface ProviderFixtureConfig {
  readonly provider: ProviderName;
  readonly url: string;
  readonly apiKey: string;
  readonly model: string;
  readonly createAdapter: (options: {
    authorize: (signal: AbortSignal) => Promise<void>;
  }) => AnthropicProviderAdapter | OpenAIProviderAdapter;
  readonly buildFrames: (deltas: readonly string[], usage: ProviderUsage) => Array<SseFrame>;
}

interface SseFrame {
  readonly event: string;
  readonly data: Record<string, unknown>;
}

const STREAM_DELTAS = ['café ', '中文 ', '🧪 ok'] as const;
const EXPECTED_TEXT = STREAM_DELTAS.join('');
const EXPECTED_USAGE: ProviderUsage = { inputTokens: 17, outputTokens: 29 };
const SENTINEL_TRANSPORT_ERROR = 'SENTINEL_INTERRUPTED_STREAM_DIAGNOSTIC';

function publicErrorSurface(error: unknown): string {
  const parts: string[] = [String(error)];
  if (error instanceof Error) {
    parts.push(error.name, error.message, error.stack ?? '');
    if ('cause' in error) parts.push(publicErrorSurface(error.cause));
  }
  if (error && typeof error === 'object') {
    parts.push(JSON.stringify(error));
    for (const [key, value] of Object.entries(error)) {
      parts.push(`${key}:${String(value)}`);
    }
  }
  return parts.join('\n');
}

function anthropicFrames(deltas: readonly string[], usage: ProviderUsage): SseFrame[] {
  return [
    {
      event: 'message_start',
      data: {
        type: 'message_start',
        message: {
          id: 'msg_frag_owned',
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
      data: {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      },
    },
    ...deltas.map((text) => ({
      event: 'content_block_delta',
      data: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text },
      },
    })),
    {
      event: 'content_block_stop',
      data: { type: 'content_block_stop', index: 0 },
    },
    {
      event: 'message_delta',
      data: {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: usage.outputTokens },
      },
    },
    {
      event: 'message_stop',
      data: { type: 'message_stop' },
    },
  ];
}

function openaiFrames(deltas: readonly string[], usage: ProviderUsage): SseFrame[] {
  const model = 'synthetic-owned-model';
  const fullText = deltas.join('');
  const part = (text: string) => ({ type: 'output_text', text, annotations: [] });
  const item = (text: string, status: 'in_progress' | 'completed') => ({
    id: 'msg_frag_owned',
    type: 'message',
    role: 'assistant',
    status,
    content: status === 'in_progress' && text === '' ? [] : [part(text)],
  });
  const baseResponse = (
    status: 'in_progress' | 'completed',
    output: unknown[],
    rawUsage: Record<string, number> | null,
  ) => ({
    id: 'resp_frag_owned',
    object: 'response',
    model,
    status,
    error: null,
    incomplete_details: null,
    output,
    usage: rawUsage,
  });
  const index = { item_id: 'msg_frag_owned', output_index: 0, content_index: 0 };
  const rawPayloads: Array<Record<string, unknown>> = [
    {
      type: 'response.created',
      response: baseResponse('in_progress', [], null),
    },
    {
      type: 'response.in_progress',
      response: baseResponse('in_progress', [], null),
    },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: item('', 'in_progress'),
    },
    {
      type: 'response.content_part.added',
      ...index,
      part: part(''),
    },
    ...deltas.map((delta) => ({
      type: 'response.output_text.delta',
      ...index,
      delta,
    })),
    {
      type: 'response.output_text.done',
      ...index,
      text: fullText,
    },
    {
      type: 'response.content_part.done',
      ...index,
      part: part(fullText),
    },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item: item(fullText, 'completed'),
    },
    {
      type: 'response.completed',
      response: baseResponse('completed', [item(fullText, 'completed')], {
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        total_tokens: usage.inputTokens + usage.outputTokens,
      }),
    },
  ];
  return rawPayloads.map((payload, sequence_number) => ({
    event: String(payload['type']),
    data: { ...payload, sequence_number },
  }));
}

const PROVIDERS: readonly ProviderFixtureConfig[] = [
  {
    provider: 'anthropic',
    url: 'https://api.anthropic.com/v1/messages',
    apiKey: 'synthetic-commercial-api-key-for-owned-protocol-tests',
    model: 'claude-sonnet-4-6',
    createAdapter: ({ authorize }) =>
      new AnthropicProviderAdapter({
        apiKey: 'synthetic-commercial-api-key-for-owned-protocol-tests',
        authorize,
      }),
    buildFrames: anthropicFrames,
  },
  {
    provider: 'openai',
    url: 'https://api.openai.com/v1/responses',
    apiKey: 'synthetic-owned-commercial-key',
    model: 'synthetic-owned-model',
    createAdapter: ({ authorize }) =>
      new OpenAIProviderAdapter({
        apiKey: 'synthetic-owned-commercial-key',
        model: 'synthetic-owned-model',
        authorize,
      }),
    buildFrames: openaiFrames,
  },
];

function encodeFrame(frame: SseFrame): Buffer {
  return Buffer.from(
    `event: ${frame.event}\r\ndata: ${JSON.stringify(frame.data)}\r\n\r\n`,
    'utf8',
  );
}

function encodeStream(frames: readonly SseFrame[]): Buffer {
  return Buffer.concat(frames.map(encodeFrame));
}

function splitAtOffsets(bytes: Uint8Array, rawOffsets: readonly number[]): Uint8Array[] {
  const unique = [...new Set(rawOffsets)]
    .filter((offset) => offset > 0 && offset < bytes.byteLength)
    .sort((a, b) => a - b);
  const chunks: Uint8Array[] = [];
  let start = 0;
  for (const end of unique) {
    chunks.push(bytes.subarray(start, end));
    start = end;
  }
  if (start < bytes.byteLength) chunks.push(bytes.subarray(start));
  return chunks;
}

function indexOfSubarray(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  outer: for (let i = from; i <= haystack.byteLength - needle.byteLength; i += 1) {
    for (let j = 0; j < needle.byteLength; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function makeMultibyteAndCrlfChunks(bytes: Uint8Array): Uint8Array[] {
  const offsets: number[] = [];
  // Split inside 2-byte 'é', 3-byte '中', and 4-byte '🧪' UTF-8 sequences.
  for (const sample of ['é', '中', '🧪']) {
    const seq = Buffer.from(sample, 'utf8');
    const pos = indexOfSubarray(bytes, seq);
    expect(pos).toBeGreaterThan(-1);
    for (let inner = 1; inner < seq.byteLength; inner += 1) {
      offsets.push(pos + inner);
    }
  }
  // Split between CR and LF in line separators and blank-line event delimiters.
  const crlf = Buffer.from('\r\n', 'utf8');
  let search = 0;
  while (true) {
    const pos = indexOfSubarray(bytes, crlf, search);
    if (pos < 0) break;
    offsets.push(pos + 1);
    search = pos + 2;
  }
  return splitAtOffsets(bytes, offsets);
}

function makeEventBoundarySplitChunks(frames: readonly SseFrame[]): Uint8Array[] {
  const buffers = frames.map(encodeFrame);
  const chunks: Uint8Array[] = [];
  for (const frame of buffers) {
    const dataIndex = indexOfSubarray(frame, Buffer.from('\r\ndata: ', 'utf8'));
    expect(dataIndex).toBeGreaterThan(0);
    // Split between event header and data line, and between trailing CRLFs.
    chunks.push(frame.subarray(0, dataIndex + 1));
    chunks.push(frame.subarray(dataIndex + 1, frame.byteLength - 2));
    chunks.push(frame.subarray(frame.byteLength - 2));
  }
  return chunks;
}

function makeCoalescedChunks(frames: readonly SseFrame[]): Uint8Array[] {
  const midpoint = Math.floor(frames.length / 2);
  return [encodeStream(frames.slice(0, midpoint)), encodeStream(frames.slice(midpoint))];
}

function makeMixedSplitAndCoalesceChunks(frames: readonly SseFrame[]): Uint8Array[] {
  // Split through the frame containing the 4-byte emoji so all multibyte
  // sequences and CRLFs in the prefix are fragmented, then coalesce the rest.
  const lastDeltaIndex = frames.findIndex((frame) => JSON.stringify(frame.data).includes('🧪'));
  expect(lastDeltaIndex).toBeGreaterThan(-1);
  expect(lastDeltaIndex).toBeLessThan(frames.length - 2);
  const splitPrefix = encodeStream(frames.slice(0, lastDeltaIndex + 1));
  const coalescedTail = encodeStream(frames.slice(lastDeltaIndex + 1));
  const splitFirst = makeMultibyteAndCrlfChunks(splitPrefix);
  // Coalesce the tail of the split prefix with the entire remaining multi-frame stream.
  return [...splitFirst.slice(0, -1), Buffer.concat([splitFirst.at(-1)!, coalescedTail])];
}

interface TransportHandle {
  readonly fetchMock: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
  readonly cancelMock: ReturnType<typeof vi.fn<() => Promise<void> | void>>;
}

function stubSseTransport(
  config: ProviderFixtureConfig,
  buildStream: (
    cancelMock: ReturnType<typeof vi.fn<() => Promise<void> | void>>,
  ) => ReadableStream<Uint8Array>,
): TransportHandle {
  const cancelMock = vi.fn<() => Promise<void> | void>(() => {});
  const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    expect(String(input)).toBe(config.url);
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    const headers = new Headers(init?.headers);
    expect(headers.get('accept')).toBe('text/event-stream');
    return new Response(buildStream(cancelMock), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, cancelMock };
}

function chunkStream(
  chunks: readonly Uint8Array[],
  cancelMock: ReturnType<typeof vi.fn<() => Promise<void> | void>>,
  options: { close?: boolean; errorAfterLast?: Error } = {},
): ReadableStream<Uint8Array> {
  const { close = true, errorAfterLast } = options;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      if (!errorAfterLast && close) {
        controller.close();
      }
    },
    pull(controller) {
      if (errorAfterLast) controller.error(errorAfterLast);
    },
    cancel: () => cancelMock(),
  });
}

async function collectStream(source: AsyncIterable<ProviderStreamEvent>) {
  const events: ProviderStreamEvent[] = [];
  let error: unknown;
  try {
    for await (const event of source) events.push(event);
  } catch (caught) {
    error = caught;
  }
  return { events, error };
}

function summarizeEvents(events: readonly ProviderStreamEvent[]) {
  const completed = events.filter((event) => event.type === 'completed');
  const text = events
    .filter(
      (event): event is Extract<ProviderStreamEvent, { type: 'text_delta' }> =>
        event.type === 'text_delta',
    )
    .map((event) => event.text)
    .join('');
  return {
    text,
    completedCount: completed.length,
    terminalIsLast: events.at(-1)?.type === 'completed',
    completed: completed[0],
  };
}

function makeRequest(model: string): ProviderStreamRequest {
  return {
    model,
    messages: [{ role: 'user', content: 'Synthetic fragmentation conformance prompt.' }],
    maxOutputTokens: 128,
  };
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

describe('Native streaming adapter fragmentation conformance (offline transport seam)', () => {
  const chunkPlans = [
    {
      name: 'single-byte splits (multibyte UTF-8, CRLF, and event boundaries)',
      build: (frames: readonly SseFrame[]) => {
        const bytes = encodeStream(frames);
        return [...bytes].map((byte) => Uint8Array.of(byte));
      },
    },
    {
      name: 'targeted multibyte UTF-8 and CRLF splits',
      build: (frames: readonly SseFrame[]) => makeMultibyteAndCrlfChunks(encodeStream(frames)),
    },
    {
      name: 'event boundary splits',
      build: (frames: readonly SseFrame[]) => makeEventBoundarySplitChunks(frames),
    },
    {
      name: 'coalesced multi-frame chunks',
      build: (frames: readonly SseFrame[]) => makeCoalescedChunks(frames),
    },
    {
      name: 'mixed split prefix and coalesced multi-frame tail',
      build: (frames: readonly SseFrame[]) => makeMixedSplitAndCoalesceChunks(frames),
    },
  ] as const;

  describe.each(PROVIDERS)('$provider', (config) => {
    it.each(chunkPlans)('matches unsplit control for $name', async ({ build }) => {
      const frames = config.buildFrames(STREAM_DELTAS, EXPECTED_USAGE);
      const controlBytes = encodeStream(frames);

      // Unsplit control run.
      const controlAuthorize = vi.fn(async () => {});
      const controlTransport = stubSseTransport(config, (cancelMock) =>
        chunkStream([controlBytes], cancelMock),
      );
      const controlResult = await collectStream(
        config.createAdapter({ authorize: controlAuthorize }).stream(makeRequest(config.model)),
      );
      expect(controlResult.error).toBeUndefined();
      const controlSummary = summarizeEvents(controlResult.events);
      expect(controlSummary).toEqual({
        text: EXPECTED_TEXT,
        completedCount: 1,
        terminalIsLast: true,
        completed: {
          type: 'completed',
          finishReason: 'stop',
          usage: EXPECTED_USAGE,
        },
      });
      expect(controlAuthorize).toHaveBeenCalledTimes(1);
      expect(controlTransport.fetchMock).toHaveBeenCalledTimes(1);

      // Fragmented / coalesced run.
      const chunks = build(frames);
      expect(chunks.length).toBeGreaterThan(1);
      const authorize = vi.fn(async () => {});
      const transport = stubSseTransport(config, (cancelMock) => chunkStream(chunks, cancelMock));
      const result = await collectStream(
        config.createAdapter({ authorize }).stream(makeRequest(config.model)),
      );
      expect(result.error).toBeUndefined();
      expect(summarizeEvents(result.events)).toEqual(controlSummary);
      expect(authorize).toHaveBeenCalledTimes(1);
      expect(transport.fetchMock).toHaveBeenCalledTimes(1);
    });

    it('rejects EOF before the required provider terminal frame without false completion', async () => {
      const frames = config.buildFrames(STREAM_DELTAS, EXPECTED_USAGE).slice(0, -1);
      let admittedSignal: AbortSignal | undefined;
      stubSseTransport(config, (cancelMock) => chunkStream([encodeStream(frames)], cancelMock));
      const result = await collectStream(
        config
          .createAdapter({
            authorize: async (signal) => {
              admittedSignal = signal;
            },
          })
          .stream(makeRequest(config.model)),
      );
      expect(result.error).toBeInstanceOf(ProviderError);
      expect(result.error).toMatchObject({
        provider: config.provider,
        kind: 'output_invalid',
      });
      expect(result.events.some((event) => event.type === 'completed')).toBe(false);
      expect(admittedSignal?.aborted).toBe(true);
    });

    it('rejects truncated bytes mid-frame at EOF without false completion', async () => {
      const bytes = encodeStream(config.buildFrames(STREAM_DELTAS, EXPECTED_USAGE));
      const truncated = bytes.subarray(0, bytes.byteLength - 6);
      let admittedSignal: AbortSignal | undefined;
      stubSseTransport(config, (cancelMock) => chunkStream([truncated], cancelMock));
      const result = await collectStream(
        config
          .createAdapter({
            authorize: async (signal) => {
              admittedSignal = signal;
            },
          })
          .stream(makeRequest(config.model)),
      );
      expect(result.error).toBeInstanceOf(ProviderError);
      expect(result.error).toMatchObject({
        provider: config.provider,
        kind: 'output_invalid',
      });
      expect(result.events.some((event) => event.type === 'completed')).toBe(false);
      expect(admittedSignal?.aborted).toBe(true);
    });

    it('rejects interrupted multibyte UTF-8 bytes at EOF without false completion', async () => {
      const bytes = encodeStream(config.buildFrames(STREAM_DELTAS, EXPECTED_USAGE));
      const emoji = Buffer.from('🧪', 'utf8');
      const emojiStart = indexOfSubarray(bytes, emoji);
      expect(emojiStart).toBeGreaterThan(-1);
      // Cut in the middle of the 4-byte UTF-8 sequence.
      const truncated = bytes.subarray(0, emojiStart + 2);
      let admittedSignal: AbortSignal | undefined;
      stubSseTransport(config, (cancelMock) => chunkStream([truncated], cancelMock));
      const result = await collectStream(
        config
          .createAdapter({
            authorize: async (signal) => {
              admittedSignal = signal;
            },
          })
          .stream(makeRequest(config.model)),
      );
      expect(result.error).toBeInstanceOf(ProviderError);
      expect(result.error).toMatchObject({
        provider: config.provider,
        kind: 'output_invalid',
      });
      expect(result.events.some((event) => event.type === 'completed')).toBe(false);
      expect(admittedSignal?.aborted).toBe(true);
    });

    it('rejects a mid-stream transport interruption without false completion or raw diagnostic leakage', async () => {
      const frames = config.buildFrames(STREAM_DELTAS, EXPECTED_USAGE);
      // Enqueue enough frames to yield the first text_delta, then error the stream.
      const firstDeltaFrameIndex = frames.findIndex(
        (frame) => frame.event.includes('delta') && JSON.stringify(frame.data).includes('café'),
      );
      expect(firstDeltaFrameIndex).toBeGreaterThan(-1);
      let admittedSignal: AbortSignal | undefined;
      stubSseTransport(config, (cancelMock) =>
        chunkStream([encodeStream(frames.slice(0, firstDeltaFrameIndex + 1))], cancelMock, {
          errorAfterLast: new Error(SENTINEL_TRANSPORT_ERROR),
        }),
      );
      const result = await collectStream(
        config
          .createAdapter({
            authorize: async (signal) => {
              admittedSignal = signal;
            },
          })
          .stream(makeRequest(config.model)),
      );
      expect(result.error).toBeInstanceOf(ProviderError);
      expect(result.error).toMatchObject({ provider: config.provider });
      expect(publicErrorSurface(result.error)).not.toContain(SENTINEL_TRANSPORT_ERROR);
      expect(result.events).toContainEqual({ type: 'text_delta', text: 'café ' });
      expect(result.events.some((event) => event.type === 'completed')).toBe(false);
      expect(admittedSignal?.aborted).toBe(true);
    });

    it('cleans up transport reader and aborts operation signal on early iterator return', async () => {
      const frames = config.buildFrames(STREAM_DELTAS, EXPECTED_USAGE);
      const firstDeltaFrameIndex = frames.findIndex(
        (frame) => frame.event.includes('delta') && JSON.stringify(frame.data).includes('café'),
      );
      expect(firstDeltaFrameIndex).toBeGreaterThan(-1);
      let admittedSignal: AbortSignal | undefined;
      let releaseCancel!: () => void;
      const cancelPending = new Promise<void>((resolve) => {
        releaseCancel = resolve;
      });
      const cancelMock = vi.fn(() => cancelPending);
      const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        expect(String(input)).toBe(config.url);
        expect(init?.method).toBe('POST');
        expect(init?.redirect).toBe('error');
        return new Response(
          chunkStream([encodeStream(frames.slice(0, firstDeltaFrameIndex + 1))], cancelMock, {
            close: false,
          }),
          {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          },
        );
      });
      vi.stubGlobal('fetch', fetchMock);

      const iterator = config
        .createAdapter({
          authorize: async (signal) => {
            admittedSignal = signal;
          },
        })
        .stream(makeRequest(config.model));

      const first = await iterator.next();
      expect(first.done).toBe(false);
      expect(first.value).toEqual({ type: 'text_delta', text: 'café ' });
      expect(admittedSignal?.aborted).toBe(false);

      await iterator.return(undefined);
      expect(admittedSignal?.aborted).toBe(true);
      expect(cancelMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      releaseCancel();
      await cancelPending;
    });
  });
});
