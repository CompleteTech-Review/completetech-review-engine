import { ProviderError } from '@ctr/core';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { anthropicProtocol } from '../src/anthropic-protocol.js';
import {
  AnthropicProviderAdapter,
  probeProviderCapabilities,
  trackProviderCleanup,
  VertexAnthropicProviderAdapter,
} from '../src/index.js';

const request = {
  model: 'claude-sonnet-4-6',
  messages: [{ role: 'user' as const, content: 'Hello' }],
};
const config = {
  project: 'example-project',
  region: 'us-east5',
  accessToken: 'synthetic-token',
  authorize: async () => {},
};

function targetsHttpsHost(url: URL, host: string): boolean {
  return url.protocol === 'https:' && url.host === host;
}

afterEach(() => vi.unstubAllGlobals());

describe('Vertex Anthropic route', () => {
  it.each([
    'https://us-east5-aiplatform.googleapis.com.example.invalid/',
    'https://us-east5-aiplatform.googleapis.com@example.invalid/',
    'https://example.invalid/us-east5-aiplatform.googleapis.com',
    'https://example.invalid/?host=us-east5-aiplatform.googleapis.com',
    'https://us-east5-aiplatform.googleapis.com:8443/',
    'http://us-east5-aiplatform.googleapis.com/',
  ])('rejects %s as a destination for the regional route', (url) => {
    expect(targetsHttpsHost(new URL(url), 'us-east5-aiplatform.googleapis.com')).toBe(false);
  });

  describe.each(['anthropic', 'vertex-anthropic'])('%s runtime boundaries', (provider) => {
    function createAdapter(authorize: () => Promise<void>) {
      return provider === 'anthropic'
        ? new AnthropicProviderAdapter({ apiKey: 'synthetic-key', authorize })
        : new VertexAnthropicProviderAdapter({ ...config, authorize });
    }

    it('preserves route identity on cancellation and waits for pending authorization cleanup', async () => {
      const controller = new AbortController();
      const drain = trackProviderCleanup(controller.signal);
      let finish!: () => void;
      const authorization = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const adapter = createAdapter(() => authorization);
      const result = adapter.invoke(request, { signal: controller.signal });
      controller.abort();
      await expect(result).rejects.toMatchObject({ provider, kind: 'cancelled' });

      const drained = vi.fn();
      const cleanup = drain().then(drained);
      await Promise.resolve();
      expect(drained).not.toHaveBeenCalled();
      finish();
      await cleanup;
      expect(drained).toHaveBeenCalledOnce();
    });

    it('ignores public timeoutMs when scheduling invocation and streaming deadlines', async () => {
      const adapter = createAdapter(config.authorize);
      Object.assign(adapter, { timeoutMs: 600_000 });
      vi.stubGlobal('fetch', async () => new Response('', { status: 503 }));
      const timer = vi.spyOn(globalThis, 'setTimeout');
      try {
        await expect(adapter.invoke(request)).rejects.toMatchObject({ statusCode: 503 });
        await expect(adapter.stream(request).next()).rejects.toMatchObject({ statusCode: 503 });
        expect(timer.mock.calls.map(([, delay]) => delay)).toEqual([5000, 5000]);
      } finally {
        timer.mockRestore();
      }
    });

    it('ignores public cacheSystemPrefix when encoding invocation and streaming requests', async () => {
      const adapter = createAdapter(config.authorize);
      Object.assign(adapter, { cacheSystemPrefix: true });
      const input = {
        ...request,
        messages: [{ role: 'system' as const, content: 'Instructions' }, ...request.messages],
      };
      const systems: unknown[] = [];
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        systems.push((JSON.parse(init.body as string) as { system: unknown }).system);
        return new Response('', { status: 503 });
      });
      await expect(adapter.invoke(input)).rejects.toMatchObject({ statusCode: 503 });
      await expect(adapter.stream(input).next()).rejects.toMatchObject({ statusCode: 503 });
      const expected = [{ type: 'text', text: 'Instructions' }];
      expect(systems).toEqual([expected, expected]);
    });

    it('keeps the route identity on invocation and stream errors after attempted relabeling', async () => {
      const adapter = createAdapter(config.authorize);
      const other = provider === 'anthropic' ? 'vertex-anthropic' : 'anthropic';
      expect(() => Object.assign(adapter, { provider: other })).toThrow(TypeError);
      expect(Object.getOwnPropertyDescriptor(adapter, 'provider')).toMatchObject({
        value: provider,
        writable: false,
        configurable: false,
      });

      vi.stubGlobal('fetch', async () => new Response('', { status: 503 }));
      const expected = { provider, statusCode: 503 };
      await expect(adapter.invoke(request)).rejects.toMatchObject(expected);
      await expect(adapter.stream(request).next()).rejects.toMatchObject(expected);
    });

    it('keeps credential headers private even when admission always fails', () => {
      const adapter = createAdapter(async () => {
        throw new Error('denied');
      });
      expect(adapter).not.toHaveProperty('headers');
    });

    it('keeps response validation and error sanitization private', () => {
      const adapter = createAdapter(config.authorize);
      expect(adapter).not.toHaveProperty('validResult');
      expect(adapter).not.toHaveProperty('normalizeError');
    });

    it.each(['destination', 'prepare', 'body'])(
      'ignores public %s methods for invocation and streaming',
      async (name) => {
        const urls: string[] = [];
        vi.stubGlobal('fetch', async (url: string) => {
          urls.push(url);
          return new Response('', { status: 503 });
        });
        const adapter = createAdapter(config.authorize);
        const override = vi.fn(() => 'https://example.invalid/');
        Object.assign(adapter, { [name]: override });
        await expect(adapter.invoke(request)).rejects.toMatchObject({ statusCode: 503 });
        await expect(adapter.stream(request).next()).rejects.toMatchObject({ statusCode: 503 });
        expect(override).not.toHaveBeenCalled();
        const direct = 'https://api.anthropic.com/v1/messages';
        const vertex =
          'https://us-east5-aiplatform.googleapis.com/v1/projects/example-project/locations/us-east5/publishers/anthropic/models/claude-sonnet-4-6';
        expect(urls).toEqual(
          provider === 'anthropic'
            ? [direct, direct]
            : [`${vertex}:rawPredict`, `${vertex}:streamRawPredict`],
        );
      },
    );

    it('freezes the validated request before encoding', async () => {
      const encoder = vi.spyOn(anthropicProtocol, 'body');
      try {
        vi.stubGlobal('fetch', async () => new Response('', { status: 503 }));
        const adapter = createAdapter(config.authorize);
        await expect(adapter.invoke(request)).rejects.toMatchObject({ statusCode: 503 });
        await expect(adapter.stream(request).next()).rejects.toMatchObject({ statusCode: 503 });
        expect(encoder.mock.calls.map(([wire]) => Object.isFrozen(wire))).toEqual([true, true]);
      } finally {
        encoder.mockRestore();
      }
    });

    function throwingRequest(error: ProviderError) {
      return {
        ...request,
        get model(): string {
          throw error;
        },
      };
    }

    it.each(['provider', 'kind', 'statusCode'])(
      'contains a throwing ProviderError %s getter',
      async (field) => {
        const adapter = createAdapter(config.authorize);
        const error = new ProviderError({ provider, kind: 'authentication' });
        Object.defineProperty(error, field, {
          get() {
            throw new Error('sensitive prompt');
          },
        });
        const input = throwingRequest(error);
        const expected = { provider, kind: 'unknown', message: provider + ' call failed: unknown' };
        await expect(adapter.invoke(input)).rejects.toMatchObject(expected);
        await expect(adapter.stream(input).next()).rejects.toMatchObject(expected);
      },
    );

    it.each([
      { kind: 'sensitive prompt' },
      { statusCode: 'sensitive prompt' },
      { statusCode: 600 },
      { statusCode: 99 },
      { statusCode: 401.5 },
    ])('rejects malformed error fields %j', async (fields) => {
      const error = Object.assign(new ProviderError({ provider, kind: 'authentication' }), fields);
      const adapter = createAdapter(config.authorize);
      await expect(adapter.invoke(throwingRequest(error))).rejects.toMatchObject({
        provider,
        kind: 'unknown',
        statusCode: undefined,
      });
    });

    it('rebuilds even same-provider errors from a single read of each field', async () => {
      const error = new ProviderError({ provider, kind: 'authentication' });
      error.message = 'sensitive prompt';
      const kind = vi.fn().mockReturnValueOnce('authentication');
      const status = vi.fn().mockReturnValueOnce(403);
      Object.defineProperties(error, { kind: { get: kind }, statusCode: { get: status } });
      const adapter = createAdapter(config.authorize);
      await expect(adapter.invoke(throwingRequest(error))).rejects.toMatchObject({
        provider,
        kind: 'authentication',
        statusCode: 403,
        message: provider + ' call failed: authentication',
      });
      expect(kind).toHaveBeenCalledTimes(1);
      expect(status).toHaveBeenCalledTimes(1);
    });

    it.each(['admit', 'authorize'])(
      'keeps admission independent of public %s methods',
      async (name) => {
        const fetcher = vi.fn();
        vi.stubGlobal('fetch', fetcher);
        const adapter = createAdapter(async () => {
          throw new Error('denied');
        });
        Object.assign(adapter, { [name]: config.authorize });
        const denial = { provider, kind: 'authentication' };
        await expect(adapter.invoke(request)).rejects.toMatchObject(denial);
        await expect(adapter.stream(request).next()).rejects.toMatchObject(denial);
        expect(fetcher).not.toHaveBeenCalled();
      },
    );
  });

  it('exposes distinct literal provider types', () => {
    expectTypeOf<AnthropicProviderAdapter['provider']>().toEqualTypeOf<'anthropic'>();
    expectTypeOf<VertexAnthropicProviderAdapter['provider']>().toEqualTypeOf<'vertex-anthropic'>();
    expectTypeOf<AnthropicProviderAdapter>().not.toExtend<VertexAnthropicProviderAdapter>();
    expectTypeOf<VertexAnthropicProviderAdapter>().not.toExtend<AnthropicProviderAdapter>();
  });

  it('reports the original route identities after attempted relabeling', async () => {
    const event = (type: string, data: object) =>
      `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const message = {
      id: 'msg-1',
      type: 'message',
      role: 'assistant',
      model: request.model,
      content: [{ type: 'text', text: '{"verdict":"ok"}' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    const stream =
      event('message_start', {
        message: {
          ...message,
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      }) +
      event('content_block_start', { index: 0, content_block: { type: 'text', text: 'ok' } }) +
      event('content_block_stop', { index: 0 }) +
      event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }) +
      event('message_stop', {});
    const urls: URL[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        urls.push(new URL(url));
        const body = JSON.parse(init.body as string) as { stream: boolean };
        return body.stream
          ? new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
          : new Response(JSON.stringify(message), {
              headers: { 'content-type': 'application/json' },
            });
      }),
    );
    const direct = new AnthropicProviderAdapter({
      apiKey: 'synthetic-key',
      authorize: config.authorize,
    });
    const vertex = new VertexAnthropicProviderAdapter(config);
    Reflect.set(direct, 'provider', 'vertex-anthropic');
    Reflect.set(vertex, 'provider', 'anthropic');
    const directReport = await probeProviderCapabilities(direct, request.model);
    const vertexReport = await probeProviderCapabilities(vertex, request.model);
    expect(directReport).toMatchObject({ provider: 'anthropic', model: request.model });
    expect(vertexReport).toMatchObject({
      provider: 'vertex-anthropic',
      model: request.model,
      profile: directReport.profile,
    });
    expect(urls).toHaveLength(4);
    expect(urls.slice(0, 2).every((url) => targetsHttpsHost(url, 'api.anthropic.com'))).toBe(true);
    expect(
      urls.slice(2).every((url) => targetsHttpsHost(url, 'us-east5-aiplatform.googleapis.com')),
    ).toBe(true);
  });

  it('labels validation, protocol, transport, cancellation and stream errors with the Vertex identity', async () => {
    const adapter = new VertexAnthropicProviderAdapter(config);
    const provider = 'vertex-anthropic';
    expect(() => new VertexAnthropicProviderAdapter({ ...config, region: 'global' })).toThrow(
      expect.objectContaining({ provider, kind: 'invalid_request' }),
    );
    expect(() => new VertexAnthropicProviderAdapter({ ...config, accessToken: '' })).toThrow(
      expect.objectContaining({ provider, kind: 'invalid_request' }),
    );
    await expect(adapter.invoke({ ...request, model: 'unsupported' })).rejects.toMatchObject({
      provider,
      kind: 'invalid_request',
    });
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(adapter.invoke(request, { signal: cancelled.signal })).rejects.toMatchObject({
      provider,
      kind: 'cancelled',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 429 })),
    );
    await expect(adapter.invoke(request)).rejects.toMatchObject({
      provider,
      kind: 'rate_limited',
      statusCode: 429,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } })),
    );
    await expect(adapter.invoke(request)).rejects.toMatchObject({
      provider,
      kind: 'output_invalid',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('event: message_start\ndata: {}\n\n', {
            headers: { 'content-type': 'text/event-stream' },
          }),
      ),
    );
    await expect(async () => {
      for await (const _event of adapter.stream(request)) {
        /* consume until failure */
      }
    }).rejects.toMatchObject({ provider, kind: 'output_invalid' });
    const timed = new VertexAnthropicProviderAdapter({
      ...config,
      timeoutMs: 100,
      authorize: async () => new Promise<void>(() => {}),
    });
    await expect(timed.invoke(request)).rejects.toMatchObject({ provider, kind: 'timeout' });
  });
  it('pins the destination and request to the configured region', async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'msg-1',
            type: 'message',
            role: 'assistant',
            model: request.model,
            content: [{ type: 'text', text: 'Hi' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetcher);
    const adapter = new VertexAnthropicProviderAdapter(config);
    expect(adapter.provider).toBe('vertex-anthropic');
    expect(await adapter.invoke(request)).toMatchObject({
      provider: 'vertex-anthropic',
      text: 'Hi',
    });
    const [url, options] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://us-east5-aiplatform.googleapis.com/v1/projects/example-project/locations/us-east5/publishers/anthropic/models/claude-sonnet-4-6:rawPredict',
    );
    expect(options.redirect).toBe('error');
    expect(options.headers).toMatchObject({ authorization: 'Bearer synthetic-token' });
    expect(JSON.parse(options.body as string)).toMatchObject({
      anthropic_version: 'vertex-2023-10-16',
      stream: false,
    });
    expect(JSON.parse(options.body as string)).not.toHaveProperty('model');
  });
  it('returns a complete streamed response from the regional method', async () => {
    const event = (type: string, data: object) =>
      `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const response =
      event('message_start', {
        message: {
          id: 'msg-1',
          type: 'message',
          role: 'assistant',
          model: request.model,
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      }) +
      event('content_block_start', { index: 0, content_block: { type: 'text', text: 'Hi' } }) +
      event('content_block_stop', { index: 0 }) +
      event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }) +
      event('message_stop', {});
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response(response, { headers: { 'content-type': 'text/event-stream' } }),
      ),
    );
    const events = [];
    for await (const item of new VertexAnthropicProviderAdapter(config).stream(request))
      events.push(item);
    expect(events).toMatchObject([
      { type: 'text_delta', text: 'Hi' },
      { type: 'completed', finishReason: 'stop' },
    ]);
  });
  it('keeps simultaneous requests on their own pinned regions', async () => {
    const urls: URL[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(new URL(url));
        return new Response(
          JSON.stringify({
            id: 'msg-1',
            type: 'message',
            role: 'assistant',
            model: request.model,
            content: [{ type: 'text', text: 'Hi' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    const first = new VertexAnthropicProviderAdapter(config);
    const second = new VertexAnthropicProviderAdapter({ ...config, region: 'europe-west1' });
    await Promise.all([first.invoke(request), second.invoke(request)]);
    expect(urls).toHaveLength(2);
    expect(
      urls.some(
        (url) =>
          targetsHttpsHost(url, 'us-east5-aiplatform.googleapis.com') &&
          url.pathname ===
            '/v1/projects/example-project/locations/us-east5/publishers/anthropic/models/claude-sonnet-4-6:rawPredict',
      ),
    ).toBe(true);
    expect(
      urls.some(
        (url) =>
          targetsHttpsHost(url, 'europe-west1-aiplatform.googleapis.com') &&
          url.pathname ===
            '/v1/projects/example-project/locations/europe-west1/publishers/anthropic/models/claude-sonnet-4-6:rawPredict',
      ),
    ).toBe(true);
  });
  it('uses the regional streaming method and refuses unsupported models before network', async () => {
    const fetcher = vi.fn(async () => new Response('', { status: 503 }));
    vi.stubGlobal('fetch', fetcher);
    const adapter = new VertexAnthropicProviderAdapter(config);
    await expect(adapter.invoke({ ...request, model: 'other' })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    await expect(async () => {
      for await (const _event of adapter.stream(request)) {
        /* no output */
      }
    }).rejects.toThrow();
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe(
      'https://us-east5-aiplatform.googleapis.com/v1/projects/example-project/locations/us-east5/publishers/anthropic/models/claude-sonnet-4-6:streamRawPredict',
    );
  });
  it.each(['global', 'us-east5.evil', '../us-east5', '', 'US-east5'])(
    'rejects invalid region %s before network',
    (region) => {
      const fetcher = vi.fn();
      vi.stubGlobal('fetch', fetcher);
      expect(() => new VertexAnthropicProviderAdapter({ ...config, region })).toThrow();
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it('rejects regions that make the hostname label exceed 63 characters', () => {
    const region = `us-${'a'.repeat(48)}1`;
    expect(() => new VertexAnthropicProviderAdapter({ ...config, region })).not.toThrow();
    expect(() => new VertexAnthropicProviderAdapter({ ...config, region: `${region}1` })).toThrow(
      expect.objectContaining({ provider: 'vertex-anthropic', kind: 'invalid_request' }),
    );
  });
  it('denies each invocation and stream before network when admission fails', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const adapter = new VertexAnthropicProviderAdapter({
      ...config,
      authorize: async () => {
        throw new Error('denied');
      },
    });
    await expect(adapter.invoke(request)).rejects.toMatchObject({
      provider: 'vertex-anthropic',
      kind: 'authentication',
    });
    await expect(async () => {
      for await (const _event of adapter.stream(request)) {
        /* no output */
      }
    }).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
