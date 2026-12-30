import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderStreamEvent,
} from '@ctr/core';
import { MockProviderAdapter } from '@ctr/review';
import { AnthropicProviderAdapter, probeProviderCapabilities } from '../src/index.js';

// This harness exercises real HTTP and the production request/response codec.
// Its fetch interception is test-only: production has no configurable destination.
const API_URL = 'https://api.anthropic.com/v1/messages';
const API_KEY = 'synthetic-commercial-api-key-for-owned-protocol-tests';
const MODEL = 'claude-sonnet-4-6';
const nativeFetch = globalThis.fetch;
const disposers: Array<() => Promise<void>> = [];
const PLAIN: ProviderRequest = {
  model: MODEL,
  messages: [{ role: 'user', content: 'Synthetic protocol input.' }],
  maxOutputTokens: 32,
};
const verdict = z.object({ decision: z.enum(['approve', 'block']) });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

interface Received {
  readonly headers: IncomingHttpHeaders;
  readonly body: Record<string, unknown>;
  readonly method: string | undefined;
  readonly path: string | undefined;
}

function message(text = 'accepted', extra: Record<string, unknown> = {}) {
  return {
    id: 'msg_owned_test',
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 2, output_tokens: 3 },
    ...extra,
  };
}

function json(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function sse(type: string, data: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

function streamPrefix(text = 'accepted'): string {
  return (
    sse('message_start', {
      message: message('', {
        content: [],
        stop_reason: null,
        usage: { input_tokens: 2, output_tokens: 0 },
      }),
    }) +
    sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
    sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
  );
}

function streamSuffix(): string {
  return (
    sse('content_block_stop', { index: 0 }) +
    sse('message_delta', {
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 3 },
    }) +
    sse('message_stop', {})
  );
}

async function fixture(
  respond: (request: Received, response: ServerResponse) => void = (_request, response) => {
    json(response, message());
  },
) {
  const requests: Received[] = [];
  const firstRequest = deferred<Received>();
  const responseClosed = deferred<void>();
  const handlerErrors: unknown[] = [];
  const server = createServer(async (request, response) => {
    response.once('close', () => responseClosed.resolve());
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const received: Received = {
        headers: request.headers,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
        method: request.method,
        path: request.url,
      };
      requests.push(received);
      firstRequest.resolve(received);
      respond(received, response);
    } catch (error) {
      handlerErrors.push(error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${address.port}`;
  disposers.push(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
    expect(handlerErrors).toEqual([]);
  });
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    expect(String(input)).toBe(API_URL);
    expect(init?.redirect).toBe('error');
    return nativeFetch(`${origin}/v1/messages`, init);
  });
  vi.stubGlobal('fetch', fetch);
  return {
    requests,
    firstRequest: firstRequest.promise,
    responseClosed: responseClosed.promise,
    fetch,
  };
}

function adapter(options: Partial<ConstructorParameters<typeof AnthropicProviderAdapter>[0]> = {}) {
  return new AnthropicProviderAdapter({
    apiKey: API_KEY,
    // A synthetic test authorization, not a real provider terms approval.
    authorize: async () => {},
    ...options,
  });
}

async function collected(stream: AsyncIterable<ProviderStreamEvent>) {
  const events: ProviderStreamEvent[] = [];
  let error: unknown;
  try {
    for await (const event of stream) events.push(event);
  } catch (caught) {
    error = caught;
  }
  return { events, error };
}

afterEach(async () => {
  const results = await Promise.allSettled(
    disposers
      .splice(0)
      .reverse()
      .map((dispose) => dispose()),
  );
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const result of results) if (result.status === 'rejected') throw result.reason;
});

describe('fixed-origin Anthropic HTTP adapter', () => {
  it('keeps cache observations out of public adapter results and aggregate billing usage', async () => {
    await fixture((_request, response) =>
      json(
        response,
        message('accepted', {
          usage: {
            input_tokens: 2,
            cache_read_input_tokens: 5,
            cache_creation_input_tokens: 3,
            output_tokens: 3,
          },
        }),
      ),
    );
    const result = await adapter().invoke(PLAIN);
    expect(result).toEqual({
      provider: 'anthropic',
      model: MODEL,
      text: 'accepted',
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 3 },
      output: undefined,
    });
    expect(result).not.toHaveProperty('cacheUsage');
  });

  it.each([
    ['monthly spend cap', { error_code: 'enforced_spend_limit_reached' }, 'quota_exhausted', false],
    ['transient ramp limit', { error_code: 'unknown_ramp_limit' }, 'rate_limited', true],
    ['ordinary limit without details', undefined, 'rate_limited', true],
    ['malformed details', 'enforced_spend_limit_reached', 'rate_limited', true],
    ['malformed code', { error_code: ['enforced_spend_limit_reached'] }, 'rate_limited', true],
  ] as const)(
    'classifies HTTP429 %s for invoke and stream without parsing diagnostic messages',
    async (_name, details, kind, retryable) => {
      const diagnostic = 'sensitive-provider-message-enforced_spend_limit_reached';
      const server = await fixture((_request, response) => {
        // Intentionally no retry-after: its absence must not imply exhausted quota.
        json(response, { error: { type: 'rate_limit_error', message: diagnostic, details } }, 429);
      });
      const invoked = await adapter()
        .invoke(PLAIN)
        .catch((error: unknown) => error);
      const streamed = await collected(adapter().stream(PLAIN));
      for (const error of [invoked, streamed.error]) {
        expect(error).toBeInstanceOf(ProviderError);
        expect(error).toMatchObject({ kind, retryable, statusCode: 429 });
        expect(String(error)).not.toContain(diagnostic);
        expect(JSON.stringify(error)).not.toContain(diagnostic);
        expect(JSON.stringify(error)).not.toContain('enforced_spend_limit_reached');
        expect((error as ProviderError).cause).toBeUndefined();
      }
      expect(streamed.events).toEqual([]);
      expect(server.requests).toHaveLength(2);
    },
  );

  it.each([
    'claude-opus-5',
    'claude-sonnet-5',
    'claude-opus-4-6-latest',
    'unknown-canonical-model',
    'test-model',
  ])('rejects unqualified text-only model %s before admission', async (model) => {
    const server = await fixture();
    const authorize = vi.fn(async () => {});
    const provider = adapter({ authorize });
    const request = { ...PLAIN, model };
    await expect(provider.invoke(request)).rejects.toMatchObject({ kind: 'invalid_request' });
    const result = await collected(provider.stream(request));
    expect(result.events).toEqual([]);
    expect(result.error).toMatchObject({ kind: 'invalid_request' });
    expect(authorize).not.toHaveBeenCalled();
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it('does not expose the API key through enumerable adapter state', () => {
    const provider = adapter();
    expect(JSON.stringify(provider)).not.toContain(API_KEY);
    expect(
      Object.getOwnPropertyNames(provider).map(
        (name) => Object.getOwnPropertyDescriptor(provider, name)?.value,
      ),
    ).not.toContain(API_KEY);
    expect(Object.values(provider)).not.toContain(API_KEY);
  });

  it('rejects a known subscription credential instead of using a consumer runtime', async () => {
    const server = await fixture();
    expect(() => adapter({ apiKey: 'sk-ant-oat01-synthetic-subscription-credential' })).toThrow();
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it('rejects unsupported runtime tool declarations before invocation or streaming', async () => {
    const server = await fixture();
    const authorize = vi.fn(async () => {});
    const provider = adapter({ authorize });
    const withTools = {
      ...PLAIN,
      tools: [{ name: 'unrepresented_tool', input_schema: { type: 'object' } }],
    } as ProviderRequest;
    await expect(provider.invoke(withTools)).rejects.toMatchObject({ kind: 'invalid_request' });
    const streamed = await collected(provider.stream(withTools));
    expect(streamed.events).toEqual([]);
    expect(streamed.error).toMatchObject({ kind: 'invalid_request' });
    expect(authorize).not.toHaveBeenCalled();
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it('rejects unsupported message fields instead of silently dropping tool context', async () => {
    const server = await fixture();
    const request = {
      ...PLAIN,
      messages: [{ role: 'assistant', content: 'owned input', tool_calls: [{ id: 'call_owned' }] }],
    } as unknown as ProviderRequest;
    await expect(adapter().invoke(request)).rejects.toMatchObject({ kind: 'invalid_request' });
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it.each(
    (['request', 'message'] as const).flatMap((location) =>
      (['nonenumerable', 'symbol', 'inherited'] as const).map((kind) => ({ location, kind })),
    ),
  )('rejects $location $kind tool context before admission', async ({ location, kind }) => {
    const server = await fixture();
    const authorize = vi.fn(async () => {});
    const request = { ...PLAIN, messages: [{ role: 'user' as const, content: 'owned input' }] };
    const target = location === 'request' ? request : request.messages[0]!;
    if (kind === 'inherited') {
      Object.setPrototypeOf(target, { tools: [{ name: 'unrepresented_tool' }] });
    } else {
      Object.defineProperty(target, kind === 'symbol' ? Symbol('tools') : 'tools', {
        value: [{ name: 'unrepresented_tool' }],
        enumerable: false,
      });
    }
    const provider = adapter({ authorize });
    await expect(provider.invoke(request)).rejects.toMatchObject({ kind: 'invalid_request' });
    const streamed = await collected(provider.stream(request));
    expect(streamed.events).toEqual([]);
    expect(streamed.error).toMatchObject({ kind: 'invalid_request' });
    expect(authorize).not.toHaveBeenCalled();
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it('accepts plain records with null prototypes', async () => {
    const server = await fixture();
    const input = Object.assign(Object.create(null) as Record<string, unknown>, {
      role: 'user',
      content: 'owned input',
    });
    const request = Object.assign(Object.create(null) as ProviderRequest, {
      ...PLAIN,
      messages: [input],
    });
    expect((await adapter().invoke(request)).text).toBe('accepted');
    expect(server.requests).toHaveLength(1);
  });

  it('uses commercial-key headers, the pinned API version, and immutable request input', async () => {
    const server = await fixture();
    const request = Object.freeze({
      ...PLAIN,
      messages: Object.freeze([Object.freeze({ role: 'user' as const, content: 'owned fixture' })]),
    });
    const response = await adapter().invoke(request);
    expect(response).toEqual({
      provider: 'anthropic',
      model: MODEL,
      text: 'accepted',
      output: undefined,
      finishReason: 'stop',
      usage: { inputTokens: 2, outputTokens: 3 },
    });
    expect(server.requests).toHaveLength(1);
    const sent = server.requests[0]!;
    expect(sent.method).toBe('POST');
    expect(sent.path).toBe('/v1/messages');
    expect(sent.headers['x-api-key']).toBe(API_KEY);
    expect(sent.headers['anthropic-version']).toBe('2026-10-21');
    expect(sent.headers['authorization']).toBeUndefined();
    expect(sent.body).toMatchObject({ model: MODEL, max_tokens: 32, messages: request.messages });
    expect(request.messages[0]?.content).toBe('owned fixture');
  });

  it('sends native JSON schema and locally validates the returned text', async () => {
    const server = await fixture((_request, response) =>
      json(response, message('{"decision":"block"}')),
    );
    const response = await adapter().invoke({
      ...PLAIN,
      structuredOutput: { name: 'verdict', schema: verdict },
    });
    expect(response.output).toEqual({ decision: 'block' });
    expect(server.requests[0]?.body).toMatchObject({
      output_config: {
        format: {
          type: 'json_schema',
          schema: { type: 'object', properties: { decision: { enum: ['approve', 'block'] } } },
        },
      },
    });
  });

  it.each(['not-json', '{"decision":"invented"}', '{"notDecision":"approve"}'])(
    'rejects unvalidated structured output %s',
    async (text) => {
      const server = await fixture((_request, response) => json(response, message(text)));
      await expect(
        adapter().invoke({ ...PLAIN, structuredOutput: { name: 'verdict', schema: verdict } }),
      ).rejects.toMatchObject({ kind: 'output_invalid' });
      expect(server.requests).toHaveLength(1); // Rejection, not an unbounded repair/retry.
    },
  );

  it('counts cache-read and cache-write input tokens and emits the optional system cache breakpoint', async () => {
    const server = await fixture((_request, response) =>
      json(
        response,
        message('cached', {
          usage: {
            input_tokens: 2,
            cache_creation_input_tokens: 7,
            cache_read_input_tokens: 11,
            output_tokens: 3,
          },
        }),
      ),
    );
    const result = await adapter({ cacheSystemPrefix: true }).invoke({
      ...PLAIN,
      messages: [{ role: 'system', content: 'Shared prefix' }, ...PLAIN.messages],
    });
    expect(result.usage.inputTokens).toBe(20);
    expect(server.requests[0]?.body['system']).toEqual([
      { type: 'text', text: 'Shared prefix', cache_control: { type: 'ephemeral' } },
    ]);
  });

  it.each([1, 2])('rejects invocation with %s empty text blocks over HTTP', async (count) => {
    const server = await fixture((_request, response) =>
      json(
        response,
        message('', { content: Array.from({ length: count }, () => ({ type: 'text', text: '' })) }),
      ),
    );
    await expect(adapter().invoke(PLAIN)).rejects.toMatchObject({
      kind: 'output_invalid',
      retryable: false,
    });
    expect(server.requests).toHaveLength(1);
  });

  it('preserves a valid length finish without treating truncated JSON as valid', async () => {
    await fixture((_request, response) =>
      json(response, message('partial', { stop_reason: 'max_tokens' })),
    );
    expect((await adapter().invoke(PLAIN)).finishReason).toBe('length');
    await expect(
      adapter().invoke({ ...PLAIN, structuredOutput: { name: 'verdict', schema: verdict } }),
    ).rejects.toMatchObject({ kind: 'output_invalid' });
  });

  it.each([
    { model: 'a-different-served-model' },
    { usage: { input_tokens: -1, output_tokens: 3 } },
    { usage: { input_tokens: 1.5, output_tokens: 3 } },
    { usage: { input_tokens: 1, output_tokens: 33 } },
    {
      usage: {
        input_tokens: Number.MAX_SAFE_INTEGER,
        cache_read_input_tokens: 1,
        output_tokens: 3,
      },
    },
    {
      content: [{ type: 'tool_use', id: 'tool-owned', name: 'unsafe', input: {} }],
      stop_reason: 'tool_use',
    },
    { content: [{ type: 'thinking', thinking: 'not part of the text-only port' }] },
  ])('rejects unsupported or malformed provider result %#', async (extra) => {
    await fixture((_request, response) => json(response, message('invalid', extra)));
    await expect(adapter().invoke(PLAIN)).rejects.toMatchObject({ kind: 'output_invalid' });
  });

  it.each([
    [429, 'rate_limit_error', 'rate_limited', true],
    [429, 'insufficient_quota', 'quota_exhausted', false],
    [401, 'authentication_error', 'authentication', false],
    [400, 'invalid_request_error', 'invalid_request', false],
    [529, 'overloaded_error', 'unavailable', true],
  ] as const)(
    'normalizes HTTP %s/%s once without leaking provider diagnostics',
    async (status, type, kind, retryable) => {
      const secret = 'prompt-and-credential-must-not-become-an-error-message';
      const server = await fixture((_request, response) =>
        json(response, { type: 'error', error: { type, message: secret } }, status),
      );
      const failure = await adapter()
        .invoke(PLAIN)
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ProviderError);
      expect(failure).toMatchObject({ kind, retryable, statusCode: status });
      expect(String(failure)).not.toContain(secret);
      expect(JSON.stringify(failure)).not.toContain(secret);
      expect(server.requests).toHaveLength(1);
    },
  );

  it('checks authorization before revealing credentials to transport', async () => {
    const server = await fixture();
    const authorize = vi.fn(async () => {
      throw new Error('sensitive terms store detail');
    });
    const failure = await adapter({ authorize })
      .invoke(PLAIN)
      .catch((error: unknown) => error);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(failure).toBeInstanceOf(ProviderError);
    expect(String(failure)).not.toContain('sensitive terms store detail');
    expect(server.fetch).not.toHaveBeenCalled();
    expect(server.requests).toEqual([]);
  });

  it.each([500, 504])(
    'classifies native HTTP %s timeout_error as retryable timeout',
    async (status) => {
      const secret = 'sensitive-native-timeout-detail';
      const server = await fixture((_request, response) =>
        json(
          response,
          {
            type: 'error',
            error: { type: 'timeout_error', message: secret },
          },
          status,
        ),
      );
      const failure = await adapter()
        .invoke(PLAIN)
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ProviderError);
      expect(failure).toMatchObject({ kind: 'timeout', retryable: true, statusCode: status });
      expect(String(failure)).not.toContain(secret);
      expect(JSON.stringify(failure)).not.toContain(secret);
      expect(server.requests).toHaveLength(1);
    },
  );

  it('classifies native HTTP402 billing_error with its original status and no retry', async () => {
    const secret = 'sensitive-native-billing-detail';
    const server = await fixture((_request, response) =>
      json(
        response,
        {
          type: 'error',
          error: { type: 'billing_error', message: secret },
        },
        402,
      ),
    );
    const failure = await adapter()
      .invoke(PLAIN)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProviderError);
    expect(failure).toMatchObject({ kind: 'quota_exhausted', retryable: false, statusCode: 402 });
    expect(String(failure)).not.toContain(secret);
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect(server.requests).toHaveLength(1);
  });

  it.each([
    [429, 'rate_limited'],
    [503, 'unavailable'],
  ] as const)(
    'preserves HTTP %s classification when the error body exceeds its bound',
    async (status, kind) => {
      const secret = 'sensitive-vendor-error-diagnostic';
      const server = await fixture((_request, response) =>
        json(
          response,
          {
            error: { type: 'unknown_future_error', message: `${secret}${'x'.repeat(8193)}` },
          },
          status,
        ),
      );
      const failure = await adapter()
        .invoke(PLAIN)
        .catch((error: unknown) => error);
      expect(failure).toMatchObject({ kind, statusCode: status, retryable: true });
      expect(String(failure)).not.toContain(secret);
      expect(JSON.stringify(failure)).not.toContain(secret);
      expect(server.requests).toHaveLength(1);
    },
  );

  it('classifies an opaque malformed 5xx body by HTTP status without retaining it', async () => {
    const secret = 'sensitive-unparseable-provider-diagnostic';
    const server = await fixture((_request, response) => {
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(secret);
    });
    const failure = await adapter()
      .invoke(PLAIN)
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ kind: 'unavailable', statusCode: 503, retryable: true });
    expect(String(failure)).not.toContain(secret);
    expect(server.requests).toHaveLength(1);
  });

  it('rechecks authorization for every invocation rather than caching approval', async () => {
    const server = await fixture();
    let permitted = true;
    const authorize = vi.fn(async () => {
      if (!permitted) throw new Error('revoked');
    });
    const provider = adapter({ authorize });
    await provider.invoke(PLAIN);
    permitted = false;
    await expect(provider.invoke(PLAIN)).rejects.toBeInstanceOf(ProviderError);
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(server.requests).toHaveLength(1);
  });

  it('owns the request snapshot across asynchronous authorization', async () => {
    const server = await fixture();
    const entered = deferred<void>();
    const resume = deferred<void>();
    const messages = [{ role: 'user' as const, content: 'original input' }];
    const request = { model: MODEL, messages, maxOutputTokens: 32 };
    const pending = adapter({
      authorize: async () => {
        entered.resolve();
        await resume.promise;
      },
    }).invoke(request);
    await entered.promise;
    messages[0]!.content = 'mutated after admission';
    request.maxOutputTokens = 8192;
    resume.resolve();
    await pending;
    expect(server.requests[0]?.body).toMatchObject({
      max_tokens: 32,
      messages: [{ role: 'user', content: 'original input' }],
    });
  });

  it('rejects a pre-aborted caller before authorization or transport', async () => {
    const server = await fixture();
    const controller = new AbortController();
    controller.abort();
    const authorize = vi.fn(async () => {});
    await expect(
      adapter({ authorize }).invoke(PLAIN, { signal: controller.signal }),
    ).rejects.toMatchObject({ kind: 'cancelled' });
    expect(authorize).not.toHaveBeenCalled();
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it('cancels in-flight HTTP and closes the owned response', async () => {
    const server = await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"pending":');
    });
    const controller = new AbortController();
    const pending = adapter().invoke(PLAIN, { signal: controller.signal });
    await server.firstRequest;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'cancelled' });
    await server.responseClosed;
  });

  it('bounds an unresolved authorization without starting HTTP', async () => {
    const server = await fixture();
    let observed: AbortSignal | undefined;
    const provider = adapter({
      timeoutMs: 100,
      authorize: (signal) => {
        observed = signal;
        return new Promise<void>(() => {});
      },
    });
    await expect(provider.invoke(PLAIN)).rejects.toMatchObject({ kind: 'timeout' });
    expect(observed?.aborted).toBe(true);
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it('bounds a body which never finishes and closes the owned response', async () => {
    const server = await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"unfinished":');
    });
    const pending = adapter({ timeoutMs: 1000 }).invoke(PLAIN);
    await server.firstRequest;
    await expect(pending).rejects.toMatchObject({ kind: 'timeout' });
    await server.responseClosed;
  });

  it('refuses redirects without forwarding the API key to another server', async () => {
    let unexpectedRequests = 0;
    const destination = createServer((_request, response) => {
      unexpectedRequests += 1;
      response.end('must not be reached');
    });
    await new Promise<void>((resolve) => destination.listen(0, '127.0.0.1', resolve));
    const address = destination.address() as AddressInfo;
    disposers.push(async () => {
      await new Promise<void>((resolve) => {
        destination.close(() => resolve());
        destination.closeAllConnections();
      });
    });
    const server = await fixture((_request, response) => {
      response.writeHead(307, { location: `http://127.0.0.1:${address.port}/steal` });
      response.end();
    });
    await expect(adapter().invoke(PLAIN)).rejects.toBeInstanceOf(ProviderError);
    expect(server.requests).toHaveLength(1);
    expect(unexpectedRequests).toBe(0);
  });

  it('rejects oversized outgoing input before any network request', async () => {
    const server = await fixture();
    await expect(
      adapter().invoke({ ...PLAIN, messages: [{ role: 'user', content: 'x'.repeat(1_048_577) }] }),
    ).rejects.toMatchObject({ kind: 'invalid_request' });
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it('rejects oversized provider bodies rather than returning a partial value', async () => {
    await fixture((_request, response) => json(response, message('x'.repeat(2_097_153))));
    await expect(adapter().invoke(PLAIN)).rejects.toMatchObject({ kind: 'output_invalid' });
  });

  it('rejects a non-JSON success response without copying its content into diagnostics', async () => {
    const secret = 'sensitive-proxy-html-body';
    await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(secret);
    });
    const failure = await adapter()
      .invoke(PLAIN)
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ kind: 'output_invalid' });
    expect(String(failure)).not.toContain(secret);
  });
});

describe('native SSE lifecycle', () => {
  it.each([
    ['timeout_error', 'timeout', true],
    ['conflict_error', 'invalid_request', false],
  ] as const)(
    'classifies native SSE %s without completion or diagnostic leakage',
    async (type, kind, retryable) => {
      const secret = 'sensitive-native-stream-error';
      const server = await fixture((_request, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(streamPrefix() + sse('error', { error: { type, message: secret } }));
      });
      const result = await collected(adapter().stream(PLAIN));
      expect(result.error).toBeInstanceOf(ProviderError);
      expect(result.error).toMatchObject({ kind, retryable });
      expect(result.events.some((event) => event.type === 'completed')).toBe(false);
      expect(String(result.error)).not.toContain(secret);
      expect(JSON.stringify(result.error)).not.toContain(secret);
      expect(server.requests).toHaveLength(1);
    },
  );

  it.each([
    ['invalid byte', Buffer.from([0xff])],
    ['incomplete sequence at EOF', Buffer.from([0xe2, 0x82])],
  ] as const)('classifies malformed SSE UTF-8 (%s) as invalid output', async (_name, bytes) => {
    const server = await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(Buffer.from(streamPrefix()));
      response.end(bytes);
    });
    const result = await collected(adapter().stream(PLAIN));
    expect(result.error).toBeInstanceOf(ProviderError);
    expect(result.error).toMatchObject({ kind: 'output_invalid', retryable: false });
    expect(result.events.some((event) => event.type === 'completed')).toBe(false);
    expect(server.requests).toHaveLength(1);
  });

  it('classifies an upfront streaming refusal without content as filtered', async () => {
    const server = await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        sse('message_start', {
          message: message('', {
            content: [],
            stop_reason: null,
            usage: { input_tokens: 2, output_tokens: 0 },
          }),
        }) +
          sse('message_delta', {
            delta: { stop_reason: 'refusal' },
            usage: { output_tokens: 0 },
          }) +
          sse('message_stop', {}),
      );
    });
    const result = await collected(adapter().stream(PLAIN));
    expect(result.events).toEqual([]);
    expect(result.error).toMatchObject({ kind: 'content_filtered', retryable: false });
    expect(server.requests).toHaveLength(1);
  });

  it.each([false, true])(
    'rejects an empty text block over HTTP without completion (empty delta: %s)',
    async (includeDelta) => {
      const server = await fixture((_request, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(
          sse('message_start', {
            message: message('', {
              content: [],
              stop_reason: null,
              usage: { input_tokens: 2, output_tokens: 0 },
            }),
          }) +
            sse('content_block_start', {
              index: 0,
              content_block: { type: 'text', text: '' },
            }) +
            (includeDelta
              ? sse('content_block_delta', {
                  index: 0,
                  delta: { type: 'text_delta', text: '' },
                })
              : '') +
            streamSuffix(),
        );
      });
      const result = await collected(adapter().stream(PLAIN));
      expect(result.events).toEqual([]);
      expect(result.error).toMatchObject({ kind: 'output_invalid', retryable: false });
      expect(server.requests).toHaveLength(1);
    },
  );

  it('emits completed only after the explicit message_stop and valid usage', async () => {
    const gate = deferred<void>();
    const server = await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(streamPrefix());
      void gate.promise.then(() => response.end(streamSuffix()));
    });
    const iterator = adapter().stream(PLAIN)[Symbol.asyncIterator]();
    expect(await iterator.next()).toEqual({
      done: false,
      value: { type: 'text_delta', text: 'accepted' },
    });
    let finished = false;
    const next = iterator.next().then((event) => {
      finished = true;
      return event;
    });
    await Promise.resolve();
    expect(finished).toBe(false);
    gate.resolve();
    expect(await next).toEqual({
      done: false,
      value: {
        type: 'completed',
        finishReason: 'stop',
        usage: { inputTokens: 2, outputTokens: 3 },
      },
    });
    expect((await iterator.next()).done).toBe(true);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.body['stream']).toBe(true);
  });

  it('rejects a truncated stream without inventing completed', async () => {
    await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(streamPrefix());
    });
    const result = await collected(adapter().stream(PLAIN));
    expect(result.events).toEqual([{ type: 'text_delta', text: 'accepted' }]);
    expect(result.error).toMatchObject({ kind: 'output_invalid' });
  });

  it('normalizes an in-stream vendor error without completion or diagnostic leakage', async () => {
    const secret = 'sensitive-stream-provider-message';
    await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        streamPrefix() + sse('error', { error: { type: 'overloaded_error', message: secret } }),
      );
    });
    const result = await collected(adapter().stream(PLAIN));
    expect(result.events.some((event) => event.type === 'completed')).toBe(false);
    expect(result.error).toMatchObject({ kind: 'unavailable', retryable: true });
    expect(String(result.error)).not.toContain(secret);
  });

  it('cancels after a delta without emitting completed', async () => {
    const server = await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(streamPrefix());
    });
    const controller = new AbortController();
    const iterator = adapter().stream(PLAIN, { signal: controller.signal })[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toEqual({ type: 'text_delta', text: 'accepted' });
    controller.abort();
    await expect(iterator.next()).rejects.toMatchObject({ kind: 'cancelled' });
    await server.responseClosed;
  });

  it('expires a paused-consumer deadline and closes its socket before the consumer resumes', async () => {
    const server = await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(streamPrefix());
    });
    const iterator = adapter({ timeoutMs: 100 }).stream(PLAIN)[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toEqual({ type: 'text_delta', text: 'accepted' });
    // No next() is pending here. Only this owned response's close event releases
    // the consumer, proving the deadline itself closes the paused network read.
    await server.responseClosed;
    await expect(iterator.next()).rejects.toMatchObject({ kind: 'timeout', retryable: true });
  });

  it('closes the body when the consumer returns early', async () => {
    const server = await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(streamPrefix());
    });
    const iterator = adapter().stream(PLAIN)[Symbol.asyncIterator]();
    await iterator.next();
    await iterator.return?.(undefined);
    await server.responseClosed;
  });

  it('rejects an oversized SSE event rather than yielding its text', async () => {
    await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(streamPrefix('x'.repeat(262_145)) + streamSuffix());
    });
    const result = await collected(adapter().stream(PLAIN));
    expect(result.events).toEqual([]);
    expect(result.error).toMatchObject({ kind: 'output_invalid' });
  });

  it('does not emit completed when a semantic event follows message_stop', async () => {
    await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        streamPrefix() +
          streamSuffix() +
          sse('content_block_delta', {
            index: 0,
            delta: { type: 'text_delta', text: 'forged post-completion data' },
          }),
      );
    });
    const result = await collected(adapter().stream(PLAIN));
    expect(result.events.some((event) => event.type === 'completed')).toBe(false);
    expect(result.error).toMatchObject({ kind: 'output_invalid' });
  });
});

describe('SSE response content type', () => {
  it('rejects mislabeled event data without yielding text or completion', async () => {
    await fixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(streamPrefix() + streamSuffix());
    });
    const result = await collected(adapter().stream(PLAIN));
    expect(result.events).toEqual([]);
    expect(result.error).toMatchObject({ kind: 'output_invalid' });
  });
});

// The same typed consumer contract runs against the existing mock and the HTTP
// adapter. Vendor protocol-only cases above are not claimed for the in-memory mock.
describe.each(['mock', 'http'] as const)('%s shared ProviderAdapter conformance', (mode) => {
  async function subject(
    authorize?: (signal: AbortSignal) => Promise<void>,
  ): Promise<ProviderAdapter> {
    if (mode === 'mock')
      return new MockProviderAdapter({
        respond: () => ({
          outcome: 'success',
          text: '{"decision":"approve"}',
          usage: { inputTokens: 2, outputTokens: 3 },
        }),
      });
    await fixture((request, response) => {
      if (request.body['stream'] === true) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(streamPrefix('{"decision":"approve"}') + streamSuffix());
      } else json(response, message('{"decision":"approve"}'));
    });
    return adapter(authorize === undefined ? {} : { authorize });
  }

  it.each(['invoke', 'stream'] as const)(
    'rejects explicit null output-token limit before %s admission',
    async (operation) => {
      const authorize = vi.fn(async () => {});
      const provider = await subject(authorize);
      const malformed = { ...PLAIN, maxOutputTokens: null } as unknown as ProviderRequest;
      if (operation === 'invoke') {
        await expect(provider.invoke(malformed)).rejects.toMatchObject({ kind: 'invalid_request' });
      } else {
        const result = await collected(provider.stream(malformed));
        expect(result.events).toEqual([]);
        expect(result.error).toMatchObject({ kind: 'invalid_request' });
      }
      expect(authorize).not.toHaveBeenCalled();
      if (mode === 'http') expect(globalThis.fetch).not.toHaveBeenCalled();
    },
  );

  it('returns locally validated structured output and normalized token usage', async () => {
    const provider = await subject();
    const response = await provider.invoke({
      ...PLAIN,
      structuredOutput: { name: 'verdict', schema: verdict },
    });
    expect(response.output).toEqual({ decision: 'approve' });
    expect(response.model).toBe(MODEL);
    expect(response.usage).toEqual({ inputTokens: 2, outputTokens: 3 });
  });

  it.each([undefined, '', 42, null])(
    'rejects invalid structured-output name %s before answering',
    async (name) => {
      const provider = await subject();
      await expect(
        provider.invoke({
          ...PLAIN,
          structuredOutput: { name, schema: verdict },
        } as unknown as ProviderRequest),
      ).rejects.toMatchObject({ kind: 'invalid_request' });
    },
  );

  it('rejects runtime structured output on the stream port', async () => {
    const provider = await subject();
    const result = await collected(
      provider.stream({
        ...PLAIN,
        structuredOutput: { name: 'verdict', schema: verdict },
      } as unknown as ProviderRequest),
    );
    expect(result.events).toEqual([]);
    expect(result.error).toMatchObject({ kind: 'invalid_request' });
  });

  it('reads structured output exactly once before invocation', async () => {
    const provider = await subject();
    let reads = 0;
    const request = { ...PLAIN };
    Object.defineProperty(request, 'structuredOutput', {
      get() {
        reads += 1;
        if (reads !== 1) throw new Error('second structured-output read');
        return { name: 'verdict', schema: verdict };
      },
    });
    expect((await provider.invoke(request)).output).toEqual({ decision: 'approve' });
    expect(reads).toBe(1);
  });

  it('preserves absent structured output without a later getter read', async () => {
    const provider = await subject();
    let reads = 0;
    const request = { ...PLAIN };
    Object.defineProperty(request, 'structuredOutput', {
      get() {
        reads += 1;
        if (reads !== 1) throw new Error('later value must not be observed');
        return undefined;
      },
    });
    expect((await provider.invoke(request)).output).toBeUndefined();
    expect(reads).toBe(1);
  });

  it('honors pre-aborted invoke and stream signals', async () => {
    const provider = await subject();
    const controller = new AbortController();
    controller.abort();
    await expect(provider.invoke(PLAIN, { signal: controller.signal })).rejects.toMatchObject({
      kind: 'cancelled',
    });
    const result = await collected(provider.stream(PLAIN, { signal: controller.signal }));
    expect(result.events).toEqual([]);
    expect(result.error).toMatchObject({ kind: 'cancelled' });
  });

  it('emits one final completed event after all text deltas', async () => {
    const provider = await subject();
    const result = await collected(provider.stream(PLAIN));
    expect(result.error).toBeUndefined();
    expect(result.events.at(-1)).toEqual({
      type: 'completed',
      finishReason: 'stop',
      usage: { inputTokens: 2, outputTokens: 3 },
    });
    expect(result.events.filter((event) => event.type === 'completed')).toHaveLength(1);
    expect(
      result.events
        .filter((event) => event.type === 'text_delta')
        .map((event) => event.text)
        .join(''),
    ).toBe('{"decision":"approve"}');
  });
});

describe('recordable provider capability probe', () => {
  function mock() {
    return new MockProviderAdapter({
      respond: (request) => ({
        outcome: 'success',
        text: request.structuredOutput === undefined ? 'ok' : '{"verdict":"ok"}',
        usage: { inputTokens: 2, outputTokens: 3 },
      }),
    });
  }

  function altered(
    mutate: (response: ProviderResponse<unknown>) => ProviderResponse<unknown>,
  ): ProviderAdapter {
    const source = mock();
    return {
      provider: source.provider,
      capabilities: source.capabilities,
      // Deliberately broken adapter: mutate after the existing mock's checks.
      // The probe must independently reject the resulting false contract claim.
      async invoke<T>(request: ProviderRequest<T>, options?: ProviderCallOptions) {
        return mutate(await source.invoke(request, options)) as ProviderResponse<T>;
      },
      stream: (request, options) => source.stream(request, options),
    };
  }

  it('runs two real HTTP operations and records only the checks actually exercised', async () => {
    const server = await fixture((request, response) => {
      if (request.body['stream'] === true) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(streamPrefix('ok') + streamSuffix());
      } else json(response, message('{"verdict":"ok"}'));
    });
    const report = await probeProviderCapabilities(adapter(), MODEL);
    expect(server.requests).toHaveLength(2);
    expect(server.requests.map((request) => request.body['stream'] === true)).toEqual([
      false,
      true,
    ]);
    expect(report).toMatchObject({
      profile: 'ctr-provider-text-json/v1',
      evidence: 'adapter-invocation',
      provider: 'anthropic',
      model: MODEL,
      usage: { inputTokens: 4, outputTokens: 6 },
    });
    expect(report.checks).toEqual(
      expect.arrayContaining([
        'invalid_request_rejection',
        'pre_cancel_rejection',
        'structured_invoke',
        'stream_completion',
      ]),
    );
    expect(report.unsupported).toContain('tool_calls');
    expect(report.notExercised).toEqual(
      expect.arrayContaining([
        'live_error_conditions',
        'cache_hit',
        'terms_eligibility',
        'retention',
      ]),
    );
  });

  it.each(['invoke', 'stream'] as const)(
    'cancels the actual probe during %s without a passing receipt or open response',
    async (phase) => {
      const started = deferred<void>();
      const closed = deferred<void>();
      const server = await fixture((request, response) => {
        const streaming = request.body['stream'] === true;
        if (!streaming && phase === 'stream') {
          json(response, message('{"verdict":"ok"}'));
          return;
        }
        response.once('close', () => closed.resolve());
        if (streaming) {
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.write(streamPrefix('unfinished probe'));
        }
        started.resolve();
      });
      const controller = new AbortController();
      const pending = probeProviderCapabilities(adapter(), MODEL, controller.signal);
      const rejection = expect(pending).rejects.toMatchObject({ kind: 'cancelled' });
      await started.promise;
      controller.abort();
      await rejection;
      await closed.promise;
      expect(server.requests).toHaveLength(phase === 'invoke' ? 1 : 2);
    },
  );

  it('rejects an OpenAI-compatible declaration before any adapter operation', async () => {
    const source = mock();
    const invoke = vi.fn();
    const stream = vi.fn(source.stream.bind(source));
    const compatible: ProviderAdapter = {
      provider: 'openai-compatible',
      capabilities: { streaming: true, structuredOutput: true },
      invoke<T>(request: ProviderRequest<T>, options?: ProviderCallOptions) {
        invoke();
        return source.invoke(request, options);
      },
      stream,
    };
    await expect(probeProviderCapabilities(compatible, MODEL)).rejects.toMatchObject({
      provider: 'provider-probe',
      kind: 'invalid_request',
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });

  it('uses the existing mock through the same probe without inventing live evidence', async () => {
    const source = mock();
    const report = await probeProviderCapabilities(source, MODEL);
    expect(report).toMatchObject({
      provider: source.provider,
      model: MODEL,
      evidence: 'adapter-invocation',
      usage: { inputTokens: 4, outputTokens: 6 },
    });
    expect(report.unsupported).toContain('tool_calls');
    expect(report.notExercised).toContain('live_error_conditions');
  });

  it('rejects an actual HTTP response with invalid structured JSON', async () => {
    const server = await fixture((_request, response) => json(response, message('not JSON')));
    await expect(probeProviderCapabilities(adapter(), MODEL)).rejects.toBeInstanceOf(ProviderError);
    expect(server.requests).toHaveLength(1);
  });

  it.each([
    [
      'text',
      (response: ProviderResponse<unknown>) => ({ ...response, text: '{"verdict":"wrong"}' }),
    ],
    [
      'output',
      (response: ProviderResponse<unknown>) => ({ ...response, output: { verdict: 'wrong' } }),
    ],
    [
      'provider',
      (response: ProviderResponse<unknown>) => ({ ...response, provider: 'a-different-provider' }),
    ],
    [
      'model',
      (response: ProviderResponse<unknown>) => ({ ...response, model: 'a-different-model' }),
    ],
    [
      'usage',
      (response: ProviderResponse<unknown>) => ({
        ...response,
        usage: { inputTokens: -1, outputTokens: 3 },
      }),
    ],
  ] as const)('independently rejects false %s in an adapter response', async (_field, mutate) => {
    await expect(probeProviderCapabilities(altered(mutate), MODEL)).rejects.toBeInstanceOf(
      ProviderError,
    );
  });

  it.each(['missing', 'duplicate', 'text-after', 'no-text'] as const)(
    'rejects a %s stream completion contract',
    async (mode) => {
      const source = mock();
      const broken: ProviderAdapter = {
        provider: source.provider,
        capabilities: source.capabilities,
        invoke: (request, options) => source.invoke(request, options),
        async *stream(request, options) {
          for await (const event of source.stream(request, options)) {
            if (mode === 'missing' && event.type === 'completed') continue;
            if (mode === 'no-text' && event.type === 'text_delta') continue;
            yield event;
            if (event.type === 'completed') {
              if (mode === 'duplicate') yield event;
              if (mode === 'text-after') yield { type: 'text_delta', text: 'not complete' };
            }
          }
        },
      };
      await expect(probeProviderCapabilities(broken, MODEL)).rejects.toBeInstanceOf(ProviderError);
    },
  );

  it('rejects an adapter that ignores a pre-aborted caller', async () => {
    const source = mock();
    const broken: ProviderAdapter = {
      provider: source.provider,
      capabilities: source.capabilities,
      invoke: (request) => source.invoke(request),
      stream: (request, options) => source.stream(request, options),
    };
    await expect(probeProviderCapabilities(broken, MODEL)).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('review regression: owned request snapshots and terminal streams', () => {
  it.each(['invoke', 'stream'] as const)(
    'snapshots the messages getter once for %s',
    async (mode) => {
      const server = await fixture((request, response) => {
        if (request.body['stream'] === true) {
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.end(streamPrefix() + streamSuffix());
        } else json(response, message());
      });
      let reads = 0;
      const request = { ...PLAIN };
      Object.defineProperty(request, 'messages', {
        get() {
          reads += 1;
          return reads < 4
            ? [{ role: 'user', content: 'validated input' }]
            : [{ role: 'user', content: 'uninspected input', tool_calls: [{ id: 'hidden' }] }];
        },
      });
      if (mode === 'invoke') expect((await adapter().invoke(request)).text).toBe('accepted');
      else expect((await collected(adapter().stream(request))).error).toBeUndefined();
      expect(reads).toBe(1);
      expect(server.requests).toHaveLength(1);
      expect(server.requests[0]?.body['messages']).toEqual([
        { role: 'user', content: 'validated input' },
      ]);
    },
  );

  it.each(['invoke', 'stream'] as const)(
    'does not validate a later clean array for %s',
    async (mode) => {
      const server = await fixture();
      const authorize = vi.fn(async () => {});
      let reads = 0;
      const request = { ...PLAIN };
      Object.defineProperty(request, 'messages', {
        get() {
          reads += 1;
          return reads === 1
            ? [{ role: 'user', content: 'unsafe input', tool_calls: [{ id: 'hidden' }] }]
            : [{ role: 'user', content: 'later clean input' }];
        },
      });
      const provider = adapter({ authorize });
      if (mode === 'invoke')
        await expect(provider.invoke(request)).rejects.toMatchObject({ kind: 'invalid_request' });
      else
        expect((await collected(provider.stream(request))).error).toMatchObject({
          kind: 'invalid_request',
        });
      expect(reads).toBe(1);
      expect(authorize).not.toHaveBeenCalled();
      expect(server.fetch).not.toHaveBeenCalled();
    },
  );

  it.each(['invoke', 'stream'] as const)(
    'reads each array element once before sending %s',
    async (mode) => {
      const server = await fixture((request, response) => {
        if (request.body['stream'] === true) {
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.end(streamPrefix() + streamSuffix());
        } else json(response, message());
      });
      let reads = 0;
      const messages = [{ role: 'user' as const, content: 'validated input' }];
      Object.defineProperty(messages, '0', {
        get() {
          reads += 1;
          return reads === 1
            ? { role: 'user', content: 'validated input' }
            : { role: 'user', content: 'uninspected input', tool_calls: [{ id: 'hidden' }] };
        },
      });
      const request = { ...PLAIN, messages };
      if (mode === 'invoke') await adapter().invoke(request);
      else expect((await collected(adapter().stream(request))).error).toBeUndefined();
      expect(reads).toBe(1);
      expect(server.requests[0]?.body['messages']).toEqual([
        { role: 'user', content: 'validated input' },
      ]);
    },
  );

  describe.each(['invoke', 'stream'] as const)('bounded indexed messages for %s', (mode) => {
    async function send(messages: ProviderRequest['messages']) {
      const provider = adapter();
      const request = { ...PLAIN, messages };
      if (mode === 'invoke') await provider.invoke(request);
      else {
        const result = await collected(provider.stream(request));
        if (result.error) throw result.error;
      }
    }

    it('ignores a finite iterator yielding 129 replacement messages', async () => {
      const server = await fixture((request, response) => {
        if (request.body['stream'] === true) {
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.end(streamPrefix() + streamSuffix());
        } else json(response, message());
      });
      const messages = [{ role: 'user' as const, content: 'indexed input' }];
      const iterator = vi.fn(function* () {
        for (let index = 0; index < 129; index += 1)
          yield { role: 'user' as const, content: 'iterator replacement' };
      });
      Object.defineProperty(messages, Symbol.iterator, { value: iterator });
      await send(messages);
      expect(iterator).not.toHaveBeenCalled();
      expect(server.requests).toHaveLength(1);
      expect(server.requests[0]?.body['messages']).toEqual([
        { role: 'user', content: 'indexed input' },
      ]);
    });

    it.each(['throwing-getter', 'nonterminating'] as const)(
      'never reads or runs a %s iterator',
      async (kind) => {
        const server = await fixture((request, response) => {
          if (request.body['stream'] === true) {
            response.writeHead(200, { 'content-type': 'text/event-stream' });
            response.end(streamPrefix() + streamSuffix());
          } else json(response, message());
        });
        const messages = [{ role: 'user' as const, content: 'indexed input' }];
        // The iterator never returns done:true. A sentinel throws on a second
        // next() so a regression fails promptly instead of hanging the runner.
        const next = vi.fn(() => {
          if (next.mock.calls.length > 1) throw new Error('unbounded iterator consumed');
          return { done: false, value: messages[0] };
        });
        const iterator = vi.fn(() => ({ next }));
        const iteratorGetter = vi.fn(() => {
          if (kind === 'throwing-getter') throw new Error('iterator must not be read');
          return iterator;
        });
        Object.defineProperty(messages, Symbol.iterator, { get: iteratorGetter });
        await send(messages);
        expect(iteratorGetter).not.toHaveBeenCalled();
        expect(iterator).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
        expect(server.requests[0]?.body['messages']).toEqual([
          { role: 'user', content: 'indexed input' },
        ]);
      },
    );

    it('rejects unsafe indexed context even when its iterator yields clean messages', async () => {
      const server = await fixture();
      const messages = [
        { role: 'user' as const, content: 'unsafe input', tool_calls: [{ id: 'hidden' }] },
      ];
      const iterator = vi.fn(function* () {
        yield { role: 'user' as const, content: 'clean replacement' };
      });
      Object.defineProperty(messages, Symbol.iterator, { value: iterator });
      await expect(send(messages)).rejects.toMatchObject({ kind: 'invalid_request' });
      expect(iterator).not.toHaveBeenCalled();
      expect(server.fetch).not.toHaveBeenCalled();
    });

    it.each([0, -1, 1.5, 129, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN])(
      'rejects captured length %s before reading entries or admission',
      async (length) => {
        const server = await fixture();
        const authorize = vi.fn(async () => {});
        const indexedRead = vi.fn();
        const messages = new Proxy([{ role: 'user' as const, content: 'input' }], {
          get(target, key, receiver) {
            if (key === 'length') return length;
            if (key === '0') indexedRead();
            return Reflect.get(target, key, receiver) as unknown;
          },
        });
        const provider = adapter({ authorize });
        const request = { ...PLAIN, messages };
        if (mode === 'invoke')
          await expect(provider.invoke(request)).rejects.toMatchObject({ kind: 'invalid_request' });
        else
          expect((await collected(provider.stream(request))).error).toMatchObject({
            kind: 'invalid_request',
          });
        expect(indexedRead).not.toHaveBeenCalled();
        expect(authorize).not.toHaveBeenCalled();
        expect(server.fetch).not.toHaveBeenCalled();
      },
    );

    it('captures length once and reads exactly the bounded indices and fields once', async () => {
      const server = await fixture((request, response) => {
        if (request.body['stream'] === true) {
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.end(streamPrefix() + streamSuffix());
        } else json(response, message());
      });
      const role = vi.fn(() => 'user' as const);
      const content = vi.fn(() => 'indexed input');
      const entry = {
        get role() {
          return role();
        },
        get content() {
          return content();
        },
      };
      const indices: string[] = [];
      let lengthReads = 0;
      const messages = new Proxy([entry], {
        get(target, key, receiver) {
          if (key === 'length') {
            lengthReads += 1;
            return lengthReads === 1 ? 1 : 129;
          }
          if (typeof key === 'string' && /^\d+$/u.test(key)) indices.push(key);
          return Reflect.get(target, key, receiver) as unknown;
        },
      });
      await send(messages);
      expect(lengthReads).toBe(1);
      expect(indices).toEqual(['0']);
      expect(role).toHaveBeenCalledTimes(1);
      expect(content).toHaveBeenCalledTimes(1);
      expect(server.requests[0]?.body['messages']).toEqual([
        { role: 'user', content: 'indexed input' },
      ]);
    });

    it('accepts the 128-message boundary', async () => {
      const server = await fixture((request, response) => {
        if (request.body['stream'] === true) {
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.end(streamPrefix() + streamSuffix());
        } else json(response, message());
      });
      await send(Array.from({ length: 128 }, () => ({ role: 'user', content: 'input' })));
      expect(server.requests[0]?.body['messages']).toHaveLength(128);
    });
  });

  it.each([null, 'end_turn', 'max_tokens'])(
    'rejects HTTP stream delta after terminal reason (%s)',
    async (stopReason) => {
      await fixture((_request, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(
          streamPrefix() +
            streamSuffix().replace(sse('message_stop', {}), '') +
            sse('message_delta', {
              delta: { stop_reason: stopReason },
              usage: { output_tokens: 4 },
            }) +
            sse('message_stop', {}),
        );
      });
      const result = await collected(adapter().stream(PLAIN));
      expect(result.error).toMatchObject({ kind: 'output_invalid', retryable: false });
      expect(result.events.some((value) => value.type === 'completed')).toBe(false);
    },
  );
});

describe('probe transport evidence limits', () => {
  it('can observe passing negative errors after a defective adapter has attempted transport', async () => {
    let attempted = 0;
    const source = new MockProviderAdapter({
      respond: (request) => ({
        outcome: 'success',
        text: request.structuredOutput === undefined ? 'ok' : '{"verdict":"ok"}',
        usage: { inputTokens: 2, outputTokens: 3 },
      }),
    });
    const defective: ProviderAdapter = {
      provider: source.provider,
      capabilities: source.capabilities,
      async invoke<T>(request: ProviderRequest<T>, options?: ProviderCallOptions) {
        // An adapter may perform I/O before returning even the expected error.
        attempted += 1;
        return source.invoke(request, options);
      },
      stream(request, options) {
        attempted += 1;
        return source.stream(request, options);
      },
    };
    const report = await probeProviderCapabilities(defective, MODEL);
    expect(attempted).toBe(4);
    expect(report.evidence).toBe('adapter-invocation');
    expect(report.checks).toContain('invalid_request_rejection');
    expect(report.checks).toContain('pre_cancel_rejection');
  });
});
