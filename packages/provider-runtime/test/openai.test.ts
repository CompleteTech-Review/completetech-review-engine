import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type ProviderRequest, type ProviderStreamEvent } from '@ctr/core';
import {
  OpenAIProviderAdapter,
  probeProviderCapabilities,
  type OpenAIProviderOptions,
} from '../src/index.js';

const URL = 'https://api.openai.com/v1/responses';
const MODEL = 'synthetic-owned-model'; // Deliberately not a commercial model availability claim.
const KEY = 'synthetic-owned-commercial-key';
const REQUEST: ProviderRequest = {
  model: MODEL,
  messages: [{ role: 'user', content: 'owned test' }],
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
const item = (text = 'ok', status = 'completed') => ({
  id: 'msg_owned',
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
function frames(text = 'ok') {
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
const sse = (values: Array<Record<string, unknown>>) =>
  values
    .map(
      (value, sequence_number) =>
        `event: ${String(value['type'])}\r\ndata: ${JSON.stringify({ ...value, sequence_number })}\r\n\r\n`,
    )
    .join('');
function json(res: ServerResponse, value: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}
async function fixture(
  respond: (res: ServerResponse, body: Record<string, unknown>) => void = (res) =>
    json(res, message()),
) {
  const requests: Array<{ body: Record<string, unknown>; authorization: string | undefined }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
    requests.push({ body, authorization: req.headers.authorization });
    respond(res, body);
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
    return nativeFetch(`${origin}/v1/responses`, init);
  });
  vi.stubGlobal('fetch', fetch);
  return { requests, fetch };
}
async function collect(source: AsyncIterable<ProviderStreamEvent>) {
  const events: ProviderStreamEvent[] = [];
  let error: unknown;
  try {
    for await (const event of source) events.push(event);
  } catch (caught) {
    error = caught;
  }
  return { events, error };
}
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

describe('OpenAI owned loopback contract (no commercial provider calls)', () => {
  it('uses fixed origin, bearer header and captured supported input; validates structured output locally', async () => {
    const server = await fixture((res) => json(res, message('{"verdict":"ok"}')));
    const authorize = vi.fn(async () => {});
    const provider = adapter({ authorize });
    expect(JSON.stringify(provider)).not.toContain(KEY);
    const result = await provider.invoke({
      ...REQUEST,
      structuredOutput: { name: 'verdict', schema: z.object({ verdict: z.literal('ok') }) },
    });
    expect(result).toEqual({
      provider: 'openai',
      model: MODEL,
      text: '{"verdict":"ok"}',
      output: { verdict: 'ok' },
      finishReason: 'stop',
      usage: { inputTokens: 2, outputTokens: 3 },
    });
    await provider.invoke(REQUEST);
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(server.requests[0]).toMatchObject({
      authorization: `Bearer ${KEY}`,
      body: {
        model: MODEL,
        input: REQUEST.messages,
        store: false,
        stream: false,
        max_output_tokens: 64,
        text: { format: { type: 'json_schema', strict: true, name: 'verdict' } },
      },
    });
  });
  it('streams actual loopback HTTP, including byte-split UTF-8 and CRLF, completing exactly once', async () => {
    await fixture((res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const byte of Buffer.from(sse(frames('héllo')))) res.write(Buffer.from([byte]));
      res.end();
    });
    expect(await collect(adapter().stream(REQUEST))).toEqual({
      error: undefined,
      events: [
        { type: 'text_delta', text: 'héllo' },
        { type: 'completed', finishReason: 'stop', usage: { inputTokens: 2, outputTokens: 3 } },
      ],
    });
  });
  it('accepts an explicitly token-limited plain response and rejects invalid structured JSON', async () => {
    await fixture((res) =>
      json(
        res,
        message('partial', {
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          output: [item('partial', 'incomplete')],
        }),
      ),
    );
    expect((await adapter().invoke(REQUEST)).finishReason).toBe('length');
    await expect(
      adapter().invoke({
        ...REQUEST,
        structuredOutput: { name: 'result', schema: z.object({ value: z.string() }) },
      }),
    ).rejects.toMatchObject({ provider: 'openai', kind: 'output_invalid' });
  });
  it.each([
    ['incomplete', 'completed'],
    ['completed', 'incomplete'],
  ] as const)(
    'rejects terminal item status %s contradicted by final response status %s',
    async (itemStatus, responseStatus) => {
      const values = frames().slice(0, -2);
      await fixture((res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          sse([
            ...values,
            { type: 'response.output_item.done', output_index: 0, item: item('ok', itemStatus) },
            {
              type: `response.${responseStatus}`,
              response: message('ok', {
                status: responseStatus,
                incomplete_details:
                  responseStatus === 'incomplete' ? { reason: 'max_output_tokens' } : null,
                output: [item('ok', responseStatus)],
              }),
            },
          ]),
        );
      });
      const result = await collect(adapter().stream(REQUEST));
      expect(result.error).toMatchObject({ provider: 'openai', kind: 'output_invalid' });
      expect(result.events).toEqual([{ type: 'text_delta', text: 'ok' }]);
    },
  );
  it.each([
    ['completed', 'stop'],
    ['incomplete', 'length'],
  ] as const)('preserves matching terminal item status %s as %s', async (status, finishReason) => {
    await fixture((res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        sse([
          ...frames().slice(0, -2),
          { type: 'response.output_item.done', output_index: 0, item: item('ok', status) },
          {
            type: `response.${status}`,
            response: message('ok', {
              status,
              incomplete_details: status === 'incomplete' ? { reason: 'max_output_tokens' } : null,
              output: [item('ok', status)],
            }),
          },
        ]),
      );
    });
    expect(await collect(adapter().stream(REQUEST))).toEqual({
      error: undefined,
      events: [
        { type: 'text_delta', text: 'ok' },
        { type: 'completed', finishReason, usage: { inputTokens: 2, outputTokens: 3 } },
      ],
    });
  });
  it.each([
    { tools: [] },
    { model: 'unconfigured' },
    { messages: [] },
    { maxOutputTokens: 15 },
    { maxOutputTokens: 8193 },
    { messages: [{ role: 'user', content: 'owned', tool_calls: [] }] },
    { structuredOutput: { name: 'bad name', schema: z.object({ value: z.string() }) } },
    { structuredOutput: { name: 'optional', schema: z.object({ value: z.string().optional() }) } },
    { structuredOutput: { name: 'root', schema: z.string() } },
    { messages: [{ role: 'user', content: 'x'.repeat(1_048_576) }] },
  ])('rejects unsupported/malformed requests before admission %#', async (extra) => {
    const authorize = vi.fn(async () => {});
    await expect(
      adapter({ authorize }).invoke({ ...REQUEST, ...extra } as ProviderRequest),
    ).rejects.toMatchObject({ provider: 'openai', kind: 'invalid_request' });
    expect(authorize).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([{}, { name: undefined }, { name: '' }, { name: 42 }, { name: null }])(
    'rejects a missing or invalid structured name before schema, admission and transport %#',
    async (fields) => {
      const authorize = vi.fn(async () => {});
      const schema = vi.fn(() => z.object({ value: z.string() }));
      const structuredOutput = {
        ...fields,
        get schema() {
          return schema();
        },
      };
      await expect(
        adapter({ authorize }).invoke({
          ...REQUEST,
          structuredOutput,
        } as unknown as ProviderRequest),
      ).rejects.toMatchObject({ provider: 'openai', kind: 'invalid_request' });
      expect(schema).not.toHaveBeenCalled();
      expect(authorize).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    },
  );
  it('snapshots each getter/index once and ignores a hostile array iterator', async () => {
    const server = await fixture();
    const content = vi.fn(() => 'owned');
    const entry = {
      role: 'user' as const,
      get content() {
        return content();
      },
    };
    const indexed = vi.fn(() => entry);
    const messages = [entry];
    Object.defineProperty(messages, '0', { get: indexed });
    const iterator = vi.fn(() => {
      throw new Error('must not run');
    });
    Object.defineProperty(messages, Symbol.iterator, { get: iterator });
    const read = vi.fn(() => messages);
    await adapter().invoke({
      ...REQUEST,
      get messages() {
        return read();
      },
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(indexed).toHaveBeenCalledTimes(1);
    expect(content).toHaveBeenCalledTimes(1);
    expect(iterator).not.toHaveBeenCalled();
    expect(server.requests[0]?.body['input']).toEqual([{ role: 'user', content: 'owned' }]);
  });
  it.each([
    ['authentication', 401, 'invalid_api_key'],
    ['quota_exhausted', 429, 'insufficient_quota'],
    ['rate_limited', 429, 'rate_limit_exceeded'],
    ['unavailable', 503, null],
    ['invalid_request', 400, null],
  ])('redacts native %s errors', async (kind, status, code) => {
    await fixture((res) => json(res, { error: { code, message: KEY } }, status as number));
    const error: unknown = await adapter()
      .invoke(REQUEST)
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ provider: 'openai', kind });
    expect(JSON.stringify(error)).not.toContain(KEY);
  });
  it.each([
    { output: [] },
    { output: [{ type: 'reasoning', summary: [] }] },
    { model: 'different' },
    { usage: { input_tokens: 2, output_tokens: 65, total_tokens: 67 } },
    { output: [item('ok'), item('extra')] },
    { status: 'failed' },
  ])('fails closed on hostile/incomplete response %#', async (extra) => {
    await fixture((res) => json(res, message('ok', extra)));
    await expect(adapter().invoke(REQUEST)).rejects.toMatchObject({
      provider: 'openai',
      kind: 'output_invalid',
    });
  });
  it.each([
    'missing',
    'duplicate',
    'after',
    'mismatch',
    'sequence',
    'unknown',
    'truncated',
    'oversized',
  ])('never completes a %s stream', async (mode) => {
    const values: Array<Record<string, unknown>> = frames();
    if (mode === 'missing') values.pop();
    if (mode === 'duplicate') values.push(values.at(-1)!);
    if (mode === 'after') values.push(values[4]!);
    if (mode === 'mismatch') values[5] = { ...values[5], text: 'wrong' };
    if (mode === 'unknown') values[4] = { ...values[4], type: 'response.reasoning_text.delta' };
    let data = sse(values);
    if (mode === 'sequence') data = data.replace('"sequence_number":4', '"sequence_number":1');
    if (mode === 'truncated') data = data.slice(0, -4);
    if (mode === 'oversized') data = 'data: ' + 'x'.repeat(262_145);
    await fixture((res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(data);
    });
    const result = await collect(adapter().stream(REQUEST));
    expect(result.error).toMatchObject({ provider: 'openai', kind: 'output_invalid' });
    expect(result.events.some((event) => event.type === 'completed')).toBe(false);
  });
  it('denies non-void or throwing admission and pre-cancelled calls without transport', async () => {
    for (const authorize of [
      async () => {
        throw new Error(KEY);
      },
      async () => false,
    ] as unknown as OpenAIProviderOptions['authorize'][]) {
      await expect(adapter({ authorize }).invoke(REQUEST)).rejects.toMatchObject({
        kind: 'authentication',
        provider: 'openai',
      });
    }
    const controller = new AbortController();
    controller.abort();
    const authorize = vi.fn(async () => {});
    await expect(
      adapter({ authorize }).invoke(REQUEST, { signal: controller.signal }),
    ).rejects.toMatchObject({ kind: 'cancelled', provider: 'openai' });
    expect(
      (await collect(adapter({ authorize }).stream(REQUEST, { signal: controller.signal }))).error,
    ).toMatchObject({ kind: 'cancelled' });
    expect(authorize).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(['admission', 'headers', 'body', 'consumer'] as const)(
    'deadline covers %s',
    async (phase) => {
      let signal: AbortSignal | undefined;
      const authorize = async (value: AbortSignal) => {
        signal = value;
        if (phase === 'admission') await new Promise<void>(() => {});
      };
      if (phase !== 'admission')
        await fixture((res) => {
          if (phase === 'body') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.write('{');
          }
          if (phase === 'consumer') {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end(sse(frames()));
          }
        });
      const provider = adapter({ authorize, timeoutMs: 100 });
      if (phase === 'consumer') {
        const source = provider.stream(REQUEST);
        expect((await source.next()).value).toEqual({ type: 'text_delta', text: 'ok' });
        await new Promise<void>((resolve) => setTimeout(resolve, 150));
        await expect(source.next()).rejects.toMatchObject({ kind: 'timeout', provider: 'openai' });
      } else
        await expect(provider.invoke(REQUEST)).rejects.toMatchObject({
          kind: 'timeout',
          provider: 'openai',
        });
      expect(signal?.aborted).toBe(true);
    },
  );
  it('closes the operation on early stream return', async () => {
    let signal: AbortSignal | undefined;
    await fixture((res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(sse(frames().slice(0, 5)));
    });
    const source = adapter({
      authorize: async (value) => {
        signal = value;
      },
    }).stream(REQUEST);
    await source.next();
    await source.return(undefined);
    expect(signal?.aborted).toBe(true);
  });
  it('rejects structured streaming and inherited extensions before transport', async () => {
    expect(
      (
        await collect(
          adapter().stream({
            ...REQUEST,
            structuredOutput: { name: 'x', schema: z.object({}) },
          } as unknown as ProviderRequest),
        )
      ).error,
    ).toMatchObject({ kind: 'invalid_request' });
    await expect(
      adapter().invoke(
        Object.assign(Object.create({ tools: [] }) as object, REQUEST) as ProviderRequest,
      ),
    ).rejects.toMatchObject({ kind: 'invalid_request' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(['admission', 'headers', 'body', 'stream'] as const)(
    'caller abort covers %s',
    async (phase) => {
      let started!: () => void;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      let admittedSignal: AbortSignal | undefined;
      const authorize = async (signal: AbortSignal) => {
        admittedSignal = signal;
        if (phase === 'admission') {
          started();
          await new Promise<void>(() => {});
        }
      };
      if (phase !== 'admission')
        await fixture((res) => {
          if (phase === 'body') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.write('{');
          }
          if (phase === 'stream') {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(sse(frames().slice(0, 4)));
          }
          started();
        });
      const controller = new AbortController();
      const provider = adapter({ authorize });
      const pending =
        phase === 'stream'
          ? provider.stream(REQUEST, { signal: controller.signal }).next()
          : provider.invoke(REQUEST, { signal: controller.signal });
      const rejection = expect(pending).rejects.toMatchObject({
        kind: 'cancelled',
        provider: 'openai',
      });
      await ready;
      controller.abort();
      await rejection;
      expect(admittedSignal?.aborted).toBe(true);
    },
  );
  it.each(['empty', 'wrong-content-type', 'malformed-utf8', 'oversized'] as const)(
    'bounds/rejects %s HTTP bodies',
    async (mode) => {
      await fixture((res) => {
        res.writeHead(200, {
          'content-type': mode === 'wrong-content-type' ? 'text/plain' : 'application/json',
        });
        res.end(
          mode === 'malformed-utf8'
            ? Buffer.from([0xff])
            : mode === 'oversized'
              ? 'x'.repeat(2_097_153)
              : '',
        );
      });
      await expect(adapter().invoke(REQUEST)).rejects.toMatchObject({
        provider: 'openai',
        kind: 'output_invalid',
      });
    },
  );
  it.each(['error', 'response.failed'])(
    'normalizes a streamed %s without diagnostics or completion',
    async (type) => {
      const error = { code: 'server_error', message: KEY };
      const last =
        type === 'error'
          ? { type, ...error }
          : { type, response: message('', { status: 'failed', error }) };
      await fixture((res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(sse([frames()[0]!, last]));
      });
      const result = await collect(adapter().stream(REQUEST));
      expect(result.error).toMatchObject({ provider: 'openai', kind: 'unavailable' });
      expect(JSON.stringify(result)).not.toContain(KEY);
      expect(result.events).toEqual([]);
    },
  );
});

describe('OpenAI shared capability probe over owned loopback HTTP', () => {
  function serve(res: ServerResponse, body: Record<string, unknown>) {
    if (body['stream'] === true) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(sse(frames('ok')));
    } else json(res, message('{"verdict":"ok"}'));
  }

  it('records an OpenAI receipt only after both real loopback operations', async () => {
    const server = await fixture(serve);
    const authorize = vi.fn(async () => {});
    const provider = adapter({ authorize });
    const invoke = vi.spyOn(provider, 'invoke');
    const stream = vi.spyOn(provider, 'stream');
    const receipt = await probeProviderCapabilities(provider, MODEL);
    expect(receipt).toEqual({
      profile: 'ctr-provider-text-json/v1',
      evidence: 'adapter-invocation',
      provider: 'openai',
      model: MODEL,
      checkedAt: expect.any(String),
      checks: [
        'invalid_request_rejection',
        'pre_cancel_rejection',
        'structured_invoke',
        'stream_completion',
      ],
      unsupported: ['tool_calls'],
      notExercised: ['live_error_conditions', 'cache_hit', 'terms_eligibility', 'retention'],
      usage: { inputTokens: 4, outputTokens: 6 },
    });
    // The probe calls the real adapter four times. Its negative cases never
    // reach admission or transport; only structured invocation and streaming do.
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(stream).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]?.[0].structuredOutput?.name).toBe('');
    expect(invoke.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(server.fetch).toHaveBeenCalledTimes(2);
    expect(server.requests.map((request) => request.body['stream'])).toEqual([false, true]);
    expect(server.requests[0]?.body['text']).toMatchObject({
      format: { type: 'json_schema', name: 'ctr_capability_probe' },
    });
  });

  it.each(['terms', 'credential'] as const)(
    'rejects %s authentication without a receipt',
    async (failure) => {
      const server = await fixture((res) =>
        json(res, { error: { code: 'invalid_api_key', message: KEY } }, 401),
      );
      const authorize = vi.fn(async () => {
        if (failure === 'terms') throw new Error(KEY);
      });
      const pending = probeProviderCapabilities(adapter({ authorize }), MODEL);
      await expect(pending).rejects.toMatchObject({ provider: 'openai', kind: 'authentication' });
      expect(authorize).toHaveBeenCalledTimes(1);
      expect(server.fetch).toHaveBeenCalledTimes(failure === 'terms' ? 0 : 1);
    },
  );

  it.each(['invoke', 'stream'] as const)(
    'cancels the actual %s probe operation without a receipt',
    async (phase) => {
      let started!: () => void;
      let closed!: () => void;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      const responseClosed = new Promise<void>((resolve) => {
        closed = resolve;
      });
      const server = await fixture((res, body) => {
        if (phase === 'stream' && body['stream'] !== true) {
          serve(res, body);
          return;
        }
        res.once('close', closed);
        if (phase === 'stream') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(sse(frames().slice(0, 4)));
        }
        started();
      });
      const controller = new AbortController();
      const outcome = probeProviderCapabilities(adapter(), MODEL, controller.signal).then(
        () => {
          throw new Error('cancelled probe unexpectedly produced a receipt');
        },
        (error: unknown) => error,
      );
      // A pre-transport rejection fails promptly instead of hanging on the server.
      await Promise.race([
        ready,
        outcome.then((error) => {
          throw error;
        }),
      ]);
      controller.abort();
      expect(await outcome).toMatchObject({ provider: 'openai', kind: 'cancelled' });
      await responseClosed;
      expect(server.requests).toHaveLength(phase === 'invoke' ? 1 : 2);
    },
  );

  it.each(['structured-json', 'empty-stream', 'truncated-stream'] as const)(
    'rejects %s output instead of producing a receipt',
    async (failure) => {
      const server = await fixture((res, body) => {
        if (failure === 'structured-json') {
          json(res, message('{"verdict":"wrong"}'));
          return;
        }
        if (body['stream'] !== true) {
          serve(res, body);
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(sse(failure === 'empty-stream' ? frames('') : frames().slice(0, -1)));
      });
      await expect(probeProviderCapabilities(adapter(), MODEL)).rejects.toMatchObject({
        provider: 'openai',
        kind: 'output_invalid',
      });
      expect(server.requests).toHaveLength(failure === 'structured-json' ? 1 : 2);
    },
  );
});
