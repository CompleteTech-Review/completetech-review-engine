import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderError, type ProviderRequest, type ProviderStreamEvent } from '@ctr/core';
import { OpenAIProviderAdapter, type OpenAIProviderOptions } from '../src/index.js';

const URL = 'https://api.openai.com/v1/responses';
const MODEL = 'synthetic-owned-model'; // Deliberately not a commercial model availability claim.
const KEY = 'synthetic-owned-commercial-key';
const REQUEST: ProviderRequest = {
  model: MODEL,
  messages: [{ role: 'user', content: 'owned terminal binding test' }],
  maxOutputTokens: 64,
};

const nativeFetch = globalThis.fetch;
const disposers: Array<() => Promise<void>> = [];

const adapter = (options: Partial<OpenAIProviderOptions> = {}) =>
  new OpenAIProviderAdapter({
    apiKey: KEY,
    model: MODEL,
    authorize: async () => {},
    ...options,
  });

const part = (text: string) => ({ type: 'output_text', text, annotations: [] });

const item = (text = 'ok', status = 'completed', id = 'msg_owned') => ({
  id,
  type: 'message',
  role: 'assistant',
  status,
  content: [part(text)],
});

const message = (text = 'ok', extra: Record<string, unknown> = {}) => ({
  id: 'resp_owned',
  object: 'response',
  model: MODEL,
  status: 'completed',
  error: null,
  incomplete_details: null,
  output: [item(text)],
  usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
  ...extra,
});

function baseFrames(text = 'ok'): Array<Record<string, unknown>> {
  const initial = message('', { status: 'in_progress', output: [], usage: null });
  const index = { item_id: 'msg_owned', output_index: 0, content_index: 0 };
  return [
    { type: 'response.created', response: initial },
    { type: 'response.in_progress', response: initial },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item('', 'in_progress'), content: [] },
    },
    { type: 'response.content_part.added', ...index, part: part('') },
    { type: 'response.output_text.delta', ...index, delta: text },
    { type: 'response.output_text.done', ...index, text },
    { type: 'response.content_part.done', ...index, part: part(text) },
    { type: 'response.output_item.done', output_index: 0, item: item(text) },
    { type: 'response.completed', response: message(text) },
  ];
}

function serializeFrames(
  values: Array<Record<string, unknown>>,
  sequenceFor: (index: number) => number = (index) => index,
): string[] {
  return values.map((value, index) => {
    const sequence_number = sequenceFor(index);
    return `event: ${String(value['type'])}\r\ndata: ${JSON.stringify({ ...value, sequence_number })}\r\n\r\n`;
  });
}

type DeliveryMode = 'single-buffer' | 'split-frame';

async function serveFrames(
  res: ServerResponse,
  encodedFrames: string[],
  mode: DeliveryMode,
): Promise<void> {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  if (mode === 'single-buffer') {
    res.end(encodedFrames.join(''));
    return;
  }
  for (const frame of encodedFrames) {
    if (res.destroyed || res.writableEnded) return;
    res.write(frame);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  if (!res.destroyed && !res.writableEnded) res.end();
}

async function fixture(encodedFrames: string[], mode: DeliveryMode) {
  let markClosed!: () => void;
  const responseClosed = new Promise<void>((resolve) => {
    markClosed = resolve;
  });
  const server = createServer((req, res) => {
    req.resume();
    res.once('close', markClosed);
    void serveFrames(res, encodedFrames, mode);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  disposers.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const fetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
    expect(url).toBe(URL);
    expect(init?.redirect).toBe('error');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>)['accept']).toBe('text/event-stream');
    return nativeFetch(`${origin}/v1/responses`, init);
  });
  vi.stubGlobal('fetch', fetch);
  return { fetch, responseClosed };
}

interface ObservedRun {
  events: ProviderStreamEvent[];
  error: unknown;
  errorProvider: string | undefined;
  errorKind: string | undefined;
  aborted: boolean;
  responseClosed: boolean;
  authorizeCalls: number;
  fetchCalls: number;
}

async function runCase(encodedFrames: string[], mode: DeliveryMode): Promise<ObservedRun> {
  const { fetch, responseClosed } = await fixture(encodedFrames, mode);
  let authorizeSignal: AbortSignal | undefined;
  const authorize = vi.fn(async (signal: AbortSignal) => {
    authorizeSignal = signal;
  });
  const events: ProviderStreamEvent[] = [];
  let error: unknown;
  try {
    for await (const event of adapter({ authorize }).stream(REQUEST)) {
      events.push(event);
    }
  } catch (caught) {
    error = caught;
  }
  await responseClosed;
  const errorProvider = error instanceof ProviderError ? error.provider : undefined;
  const errorKind = error instanceof ProviderError ? error.kind : undefined;
  return {
    events,
    error,
    errorProvider,
    errorKind,
    aborted: authorizeSignal?.aborted === true,
    responseClosed: true,
    authorizeCalls: authorize.mock.calls.length,
    fetchCalls: fetch.mock.calls.length,
  };
}

interface BindingCase {
  name: string;
  build: () => string[];
  expectedEvents: ProviderStreamEvent[];
  expectedError: 'none' | 'output_invalid';
  forbiddenSubstrings: string[];
}

const CASES: BindingCase[] = [
  {
    name: 'complete control yields text and usage once',
    build: () => serializeFrames(baseFrames('ok')),
    expectedEvents: [
      { type: 'text_delta', text: 'ok' },
      { type: 'completed', finishReason: 'stop', usage: { inputTokens: 2, outputTokens: 3 } },
    ],
    expectedError: 'none',
    forbiddenSubstrings: [KEY],
  },
  {
    name: 'token-limited control yields text and length usage once',
    build: () => {
      const values = baseFrames('ok');
      values[7] = {
        type: 'response.output_item.done',
        output_index: 0,
        item: item('ok', 'incomplete'),
      };
      values[8] = {
        type: 'response.incomplete',
        response: message('ok', {
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          output: [item('ok', 'incomplete')],
        }),
      };
      return serializeFrames(values);
    },
    expectedEvents: [
      { type: 'text_delta', text: 'ok' },
      { type: 'completed', finishReason: 'length', usage: { inputTokens: 2, outputTokens: 3 } },
    ],
    expectedError: 'none',
    forbiddenSubstrings: [KEY],
  },
  {
    name: 'response identity changed at completion',
    build: () => {
      const values = baseFrames('ok');
      values[8] = {
        type: 'response.completed',
        response: message('ok', { id: 'resp_other' }),
      };
      return serializeFrames(values);
    },
    expectedEvents: [{ type: 'text_delta', text: 'ok' }],
    expectedError: 'output_invalid',
    forbiddenSubstrings: [KEY, 'resp_other'],
  },
  {
    name: 'item identity changed at item completion',
    build: () => {
      const values = baseFrames('ok');
      values[7] = {
        type: 'response.output_item.done',
        output_index: 0,
        item: item('ok', 'completed', 'msg_other'),
      };
      return serializeFrames(values);
    },
    expectedEvents: [{ type: 'text_delta', text: 'ok' }],
    expectedError: 'output_invalid',
    forbiddenSubstrings: [KEY, 'msg_other'],
  },
  {
    name: 'content index changed during delta',
    build: () => {
      const values = baseFrames('ok');
      values[4] = { ...values[4], content_index: 1 };
      return serializeFrames(values);
    },
    expectedEvents: [],
    expectedError: 'output_invalid',
    forbiddenSubstrings: [KEY],
  },
  {
    name: 'final item text changed after valid prefix',
    build: () => {
      const values = baseFrames('ok');
      values[8] = {
        type: 'response.completed',
        response: message('ok tampered'),
      };
      return serializeFrames(values);
    },
    expectedEvents: [{ type: 'text_delta', text: 'ok' }],
    expectedError: 'output_invalid',
    forbiddenSubstrings: [KEY, 'tampered'],
  },
  {
    name: 'skipped sequence number before delta',
    build: () => serializeFrames(baseFrames('ok'), (index) => (index >= 4 ? index + 1 : index)),
    expectedEvents: [],
    expectedError: 'output_invalid',
    forbiddenSubstrings: [KEY],
  },
  {
    name: 'repeated sequence number after delta',
    build: () => serializeFrames(baseFrames('ok'), (index) => (index === 5 ? 4 : index)),
    expectedEvents: [{ type: 'text_delta', text: 'ok' }],
    expectedError: 'output_invalid',
    forbiddenSubstrings: [KEY],
  },
];

beforeEach(() =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('outbound fetch forbidden');
    }),
  ),
);

afterEach(async () => {
  for (const close of disposers.splice(0)) await close();
  vi.unstubAllGlobals();
});

describe('OpenAI streamState terminal binding over owned loopback HTTP', () => {
  it.each(CASES)(
    '$name matches between single-buffer and split-frame delivery',
    async ({ build, expectedEvents, expectedError, forbiddenSubstrings }) => {
      const encoded = build();
      const single = await runCase(encoded, 'single-buffer');
      const split = await runCase(encoded, 'split-frame');

      for (const result of [single, split]) {
        expect(result.events).toEqual(expectedEvents);
        expect(result.authorizeCalls).toBe(1);
        expect(result.fetchCalls).toBe(1);
        expect(result.aborted).toBe(true);
        expect(result.responseClosed).toBe(true);

        if (expectedError === 'none') {
          expect(result.error).toBeUndefined();
          const completed = result.events.filter((event) => event.type === 'completed');
          expect(completed).toHaveLength(1);
        } else {
          expect(result.error).toBeInstanceOf(ProviderError);
          expect(result.errorProvider).toBe('openai');
          expect(result.errorKind).toBe(expectedError);
          expect(result.events.some((event) => event.type === 'completed')).toBe(false);
          const serialized = JSON.stringify(result.error);
          for (const secret of forbiddenSubstrings) {
            expect(serialized).not.toContain(secret);
          }
        }
      }

      expect({
        events: split.events,
        errorProvider: split.errorProvider,
        errorKind: split.errorKind,
        aborted: split.aborted,
        responseClosed: split.responseClosed,
      }).toEqual({
        events: single.events,
        errorProvider: single.errorProvider,
        errorKind: single.errorKind,
        aborted: single.aborted,
        responseClosed: single.responseClosed,
      });
    },
  );
});
