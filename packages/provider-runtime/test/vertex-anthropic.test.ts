import { afterEach, describe, expect, it, vi } from 'vitest';
import { VertexAnthropicProviderAdapter } from '../src/index.js';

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

afterEach(() => vi.unstubAllGlobals());

describe('Vertex Anthropic route', () => {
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
    expect((await adapter.invoke(request)).text).toBe('Hi');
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
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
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
          url.includes('us-east5-aiplatform.googleapis.com') &&
          url.includes('/locations/us-east5/'),
      ),
    ).toBe(true);
    expect(
      urls.some(
        (url) =>
          url.includes('europe-west1-aiplatform.googleapis.com') &&
          url.includes('/locations/europe-west1/'),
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
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toContain(
      '/locations/us-east5/publishers/anthropic/models/claude-sonnet-4-6:streamRawPredict',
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
  it('denies each invocation and stream before network when admission fails', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const adapter = new VertexAnthropicProviderAdapter({
      ...config,
      authorize: async () => {
        throw new Error('denied');
      },
    });
    await expect(adapter.invoke(request)).rejects.toMatchObject({ kind: 'authentication' });
    await expect(async () => {
      for await (const _event of adapter.stream(request)) {
        /* no output */
      }
    }).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
