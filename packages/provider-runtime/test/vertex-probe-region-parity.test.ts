import { ProviderError } from '@ctr/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  probeProviderCapabilitiesWithCompletion,
  VertexAnthropicProviderAdapter,
  type ProviderCapabilityProbe,
} from '../src/index.js';

interface RouteFixture {
  readonly label: 'east' | 'west';
  readonly project: string;
  readonly region: string;
  readonly model: string;
  readonly accessToken: string;
  readonly invokeUsage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
  readonly streamUsage: {
    readonly inputTokens: number;
    readonly cacheReadInputTokens?: number;
    readonly cacheCreationInputTokens?: number;
    readonly outputTokens: number;
  };
}

interface RecordedRequest {
  readonly url: string;
  readonly origin: string;
  readonly pathname: string;
  readonly redirect: RequestRedirect | undefined;
  readonly authorization: string | null;
  readonly body: Record<string, unknown>;
}

const EAST: RouteFixture = {
  label: 'east',
  project: 'example-east-project',
  region: 'us-east5',
  model: 'claude-sonnet-4-6',
  accessToken: 'synthetic-east-token',
  invokeUsage: { inputTokens: 11, outputTokens: 5 },
  streamUsage: {
    inputTokens: 12,
    cacheReadInputTokens: 3,
    cacheCreationInputTokens: 2,
    outputTokens: 9,
  },
};

const WEST: RouteFixture = {
  label: 'west',
  project: 'example-west-project',
  region: 'europe-west1',
  model: 'claude-opus-4-6',
  accessToken: 'synthetic-west-token',
  invokeUsage: { inputTokens: 23, outputTokens: 7 },
  streamUsage: {
    inputTokens: 25,
    cacheReadInputTokens: 4,
    cacheCreationInputTokens: 2,
    outputTokens: 13,
  },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function endpoint(route: RouteFixture, method: 'rawPredict' | 'streamRawPredict'): string {
  return `https://${route.region}-aiplatform.googleapis.com/v1/projects/${route.project}/locations/${route.region}/publishers/anthropic/models/${route.model}:${method}`;
}

function expectedUsage(route: RouteFixture) {
  const streamedInput =
    route.streamUsage.inputTokens +
    (route.streamUsage.cacheReadInputTokens ?? 0) +
    (route.streamUsage.cacheCreationInputTokens ?? 0);
  return {
    inputTokens: route.invokeUsage.inputTokens + streamedInput,
    outputTokens: route.invokeUsage.outputTokens + route.streamUsage.outputTokens,
  };
}

function sse(type: string, data: object): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

function structuredMessage(route: RouteFixture): string {
  return JSON.stringify({
    id: `msg-${route.label}-invoke`,
    type: 'message',
    role: 'assistant',
    model: route.model,
    content: [{ type: 'text', text: '{"verdict":"ok"}' }],
    stop_reason: 'end_turn',
    usage: {
      input_tokens: route.invokeUsage.inputTokens,
      output_tokens: route.invokeUsage.outputTokens,
    },
  });
}

function streamPrefix(route: RouteFixture): string {
  return (
    sse('message_start', {
      message: {
        id: `msg-${route.label}-stream`,
        type: 'message',
        role: 'assistant',
        model: route.model,
        content: [],
        stop_reason: null,
        usage: {
          input_tokens: route.streamUsage.inputTokens,
          output_tokens: 0,
          ...(route.streamUsage.cacheReadInputTokens === undefined
            ? {}
            : { cache_read_input_tokens: route.streamUsage.cacheReadInputTokens }),
          ...(route.streamUsage.cacheCreationInputTokens === undefined
            ? {}
            : { cache_creation_input_tokens: route.streamUsage.cacheCreationInputTokens }),
        },
      },
    }) +
    sse('content_block_start', { index: 0, content_block: { type: 'text', text: 'o' } }) +
    sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'k' } }) +
    sse('content_block_stop', { index: 0 })
  );
}

function streamSuffix(
  outputTokens: number,
  options?: { omitStop?: boolean; cacheReadInputTokens?: number },
): string {
  const usage: Record<string, number> = { output_tokens: outputTokens };
  if (options?.cacheReadInputTokens !== undefined) {
    usage['cache_read_input_tokens'] = options.cacheReadInputTokens;
  }
  return (
    sse('message_delta', {
      delta: { stop_reason: 'end_turn' },
      usage,
    }) + (options?.omitStop ? '' : sse('message_stop', {}))
  );
}

function stagedStreamResponse(
  chunks: readonly string[],
  gate: Promise<void>,
  cleanup?: { onStart: () => void; wait: Promise<void> },
): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode(chunks[0] ?? ''));
      await gate;
      for (const chunk of chunks.slice(1)) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
    async cancel() {
      cleanup?.onStart();
      if (cleanup) await cleanup.wait;
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

function recordRequest(url: string, init: RequestInit | undefined): RecordedRequest {
  const parsed = new URL(url);
  const headers = new Headers(init?.headers);
  const rawBody = typeof init?.body === 'string' ? init.body : '';
  return {
    url,
    origin: parsed.origin,
    pathname: parsed.pathname,
    redirect: init?.redirect,
    authorization: headers.get('authorization'),
    body: JSON.parse(rawBody) as Record<string, unknown>,
  };
}

function assertRouteRequests(route: RouteFixture, recorded: readonly RecordedRequest[]) {
  expect(recorded).toHaveLength(2);
  const [invokeReq, streamReq] = recorded;
  expect(invokeReq?.url).toBe(endpoint(route, 'rawPredict'));
  expect(invokeReq?.origin).toBe(`https://${route.region}-aiplatform.googleapis.com`);
  expect(invokeReq?.redirect).toBe('error');
  expect(invokeReq?.authorization).toBe(`Bearer ${route.accessToken}`);
  expect(invokeReq?.body).toMatchObject({
    anthropic_version: 'vertex-2023-10-16',
    stream: false,
    output_config: { format: { type: 'json_schema' } },
  });
  expect(invokeReq?.body).not.toHaveProperty('model');

  expect(streamReq?.url).toBe(endpoint(route, 'streamRawPredict'));
  expect(streamReq?.origin).toBe(`https://${route.region}-aiplatform.googleapis.com`);
  expect(streamReq?.redirect).toBe('error');
  expect(streamReq?.authorization).toBe(`Bearer ${route.accessToken}`);
  expect(streamReq?.body).toMatchObject({
    anthropic_version: 'vertex-2023-10-16',
    stream: true,
  });
  expect(streamReq?.body).not.toHaveProperty('model');
  expect(streamReq?.body).not.toHaveProperty('output_config');
}

function assertPassingReceipt(route: RouteFixture, receipt: ProviderCapabilityProbe) {
  expect(receipt).toMatchObject({
    profile: 'ctr-provider-text-json/v1',
    evidence: 'adapter-invocation',
    provider: 'vertex-anthropic',
    model: route.model,
    checks: [
      'invalid_request_rejection',
      'pre_cancel_rejection',
      'structured_invoke',
      'stream_completion',
    ],
    unsupported: ['tool_calls'],
    notExercised: ['live_error_conditions', 'cache_hit', 'terms_eligibility', 'retention'],
    usage: expectedUsage(route),
  });
  expect(Number.isNaN(Date.parse(receipt.checkedAt))).toBe(false);
}

function routeForUrl(url: string): RouteFixture {
  if (url.startsWith(`https://${EAST.region}-aiplatform.googleapis.com/`)) return EAST;
  if (url.startsWith(`https://${WEST.region}-aiplatform.googleapis.com/`)) return WEST;
  throw new Error(`Unexpected regional endpoint: ${url}`);
}

afterEach(() => vi.unstubAllGlobals());

describe('Vertex Anthropic concurrent regional capability probes', () => {
  it('completes interleaved invoke and stream probes with independent regional receipts', async () => {
    const timeline: string[] = [];
    const requests: Record<RouteFixture['label'], RecordedRequest[]> = { east: [], west: [] };
    const authorizations: Record<RouteFixture['label'], number> = { east: 0, west: 0 };

    const eastInvokeArrived = deferred<void>();
    const westInvokeArrived = deferred<void>();
    const eastInvokeRelease = deferred<void>();
    const westInvokeRelease = deferred<void>();
    const eastStreamArrived = deferred<void>();
    const westStreamArrived = deferred<void>();
    const eastStreamRelease = deferred<void>();
    const westStreamRelease = deferred<void>();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const route = routeForUrl(url);
        const recorded = recordRequest(url, init);
        requests[route.label].push(recorded);
        const isStream = recorded.body['stream'] === true;
        timeline.push(`${route.label}:${isStream ? 'stream' : 'invoke'}:start`);

        if (route.label === 'east' && !isStream) {
          eastInvokeArrived.resolve();
          await eastInvokeRelease.promise;
          timeline.push('east:invoke:respond');
          return new Response(structuredMessage(route), {
            headers: { 'content-type': 'application/json' },
          });
        }
        if (route.label === 'west' && !isStream) {
          westInvokeArrived.resolve();
          await westInvokeRelease.promise;
          timeline.push('west:invoke:respond');
          return new Response(structuredMessage(route), {
            headers: { 'content-type': 'application/json' },
          });
        }
        if (route.label === 'east' && isStream) {
          eastStreamArrived.resolve();
          return stagedStreamResponse(
            [streamPrefix(route), streamSuffix(route.streamUsage.outputTokens)],
            eastStreamRelease.promise.then(() => {
              timeline.push('east:stream:end');
            }),
          );
        }
        westStreamArrived.resolve();
        return stagedStreamResponse(
          [streamPrefix(route), streamSuffix(route.streamUsage.outputTokens)],
          westStreamRelease.promise.then(() => {
            timeline.push('west:stream:end');
          }),
        );
      }),
    );

    const eastAdapter = new VertexAnthropicProviderAdapter({
      project: EAST.project,
      region: EAST.region,
      accessToken: EAST.accessToken,
      authorize: async () => {
        authorizations.east += 1;
      },
    });
    const westAdapter = new VertexAnthropicProviderAdapter({
      project: WEST.project,
      region: WEST.region,
      accessToken: WEST.accessToken,
      authorize: async () => {
        authorizations.west += 1;
      },
    });

    const eastProbe = probeProviderCapabilitiesWithCompletion(eastAdapter, EAST.model);
    const westProbe = probeProviderCapabilitiesWithCompletion(westAdapter, WEST.model);

    // Both negative checks (invalid request and pre-cancelled signal) must finish
    // locally without invoking authorize or fetch; both structured invokes arrive next.
    await Promise.all([eastInvokeArrived.promise, westInvokeArrived.promise]);
    expect(authorizations).toEqual({ east: 1, west: 1 });
    expect(requests.east).toHaveLength(1);
    expect(requests.west).toHaveLength(1);

    // Release west invoke first so west streams while east invoke is still pending.
    westInvokeRelease.resolve();
    await westStreamArrived.promise;
    expect(requests.east).toHaveLength(1);
    expect(requests.west).toHaveLength(2);

    // Now release east invoke and finish east stream while west stream is still open.
    eastInvokeRelease.resolve();
    await eastStreamArrived.promise;
    eastStreamRelease.resolve();
    const eastReceipt = await eastProbe.result;
    expect(authorizations).toEqual({ east: 2, west: 2 });

    // Finally finish west stream.
    westStreamRelease.resolve();
    const westReceipt = await westProbe.result;
    await Promise.all([eastProbe.completion, westProbe.completion]);

    expect(timeline.indexOf('west:stream:start')).toBeLessThan(
      timeline.indexOf('east:invoke:respond'),
    );
    expect(timeline.indexOf('east:stream:end')).toBeLessThan(timeline.indexOf('west:stream:end'));

    assertRouteRequests(EAST, requests.east);
    assertRouteRequests(WEST, requests.west);
    assertPassingReceipt(EAST, eastReceipt);
    assertPassingReceipt(WEST, westReceipt);
    expect(authorizations).toEqual({ east: 2, west: 2 });
  });

  it.each([
    {
      name: 'final stream output usage exceeds probe limit',
      suffix: () => streamSuffix(65),
    },
    {
      name: 'final stream cache read usage decreases',
      suffix: () =>
        streamSuffix(WEST.streamUsage.outputTokens, {
          cacheReadInputTokens: (WEST.streamUsage.cacheReadInputTokens ?? 0) - 1,
        }),
    },
    {
      name: 'final stream completion event is missing',
      suffix: () => streamSuffix(WEST.streamUsage.outputTokens, { omitStop: true }),
    },
  ])('issues a passing receipt only to the intact route when $name', async ({ suffix }) => {
    const requests: Record<RouteFixture['label'], RecordedRequest[]> = { east: [], west: [] };
    const authorizations: Record<RouteFixture['label'], number> = { east: 0, west: 0 };

    const westCleanupStarted = deferred<void>();
    const westCleanupRelease = deferred<void>();
    const streamGate = deferred<void>();
    let westCancelObserved = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const route = routeForUrl(url);
        const recorded = recordRequest(url, init);
        requests[route.label].push(recorded);
        if (recorded.body['stream'] !== true) {
          return new Response(structuredMessage(route), {
            headers: { 'content-type': 'application/json' },
          });
        }
        if (route.label === 'east') {
          return stagedStreamResponse(
            [streamPrefix(route), streamSuffix(route.streamUsage.outputTokens)],
            streamGate.promise,
          );
        }
        return stagedStreamResponse([streamPrefix(route), suffix()], streamGate.promise, {
          onStart: () => {
            westCancelObserved = true;
            westCleanupStarted.resolve();
          },
          wait: westCleanupRelease.promise,
        });
      }),
    );

    const eastAdapter = new VertexAnthropicProviderAdapter({
      project: EAST.project,
      region: EAST.region,
      accessToken: EAST.accessToken,
      authorize: async () => {
        authorizations.east += 1;
      },
    });
    const westAdapter = new VertexAnthropicProviderAdapter({
      project: WEST.project,
      region: WEST.region,
      accessToken: WEST.accessToken,
      authorize: async () => {
        authorizations.west += 1;
      },
    });

    const eastProbe = probeProviderCapabilitiesWithCompletion(eastAdapter, EAST.model);
    const westProbe = probeProviderCapabilitiesWithCompletion(westAdapter, WEST.model);
    streamGate.resolve();

    const [eastOutcome, westOutcome] = await Promise.allSettled([
      eastProbe.result,
      westProbe.result,
    ]);

    expect(eastOutcome.status).toBe('fulfilled');
    if (eastOutcome.status === 'fulfilled') {
      assertPassingReceipt(EAST, eastOutcome.value);
    }

    expect(westOutcome.status).toBe('rejected');
    if (westOutcome.status === 'rejected') {
      expect(westOutcome.reason).toBeInstanceOf(ProviderError);
      expect(westOutcome.reason).toMatchObject({
        provider: 'vertex-anthropic',
        kind: 'output_invalid',
      });
    }

    // When the corrupted route triggers stream cancellation, completion must wait for cleanup.
    if (westCancelObserved) {
      await westCleanupStarted.promise;
      let westCompleted = false;
      void westProbe.completion.then(() => {
        westCompleted = true;
      });
      await Promise.resolve();
      expect(westCompleted).toBe(false);
      westCleanupRelease.resolve();
    } else {
      westCleanupRelease.resolve();
    }

    await Promise.all([eastProbe.completion, westProbe.completion]);

    assertRouteRequests(EAST, requests.east);
    assertRouteRequests(WEST, requests.west);
    expect(authorizations).toEqual({ east: 2, west: 2 });
  });

  it('never dispatches negative probe checks or authorization for unsupported models', async () => {
    const fetcher = vi.fn();
    const authorize = vi.fn(async () => {});
    vi.stubGlobal('fetch', fetcher);

    const adapter = new VertexAnthropicProviderAdapter({
      project: EAST.project,
      region: EAST.region,
      accessToken: EAST.accessToken,
      authorize,
    });

    const invalid = probeProviderCapabilitiesWithCompletion(adapter, 'unsupported-model');
    await expect(invalid.result).rejects.toMatchObject({
      provider: 'vertex-anthropic',
      kind: 'invalid_request',
    });
    await invalid.completion;

    const cancelled = new AbortController();
    cancelled.abort();
    const aborted = probeProviderCapabilitiesWithCompletion(adapter, EAST.model, cancelled.signal);
    await expect(aborted.result).rejects.toMatchObject({
      provider: 'vertex-anthropic',
      kind: 'cancelled',
    });
    await aborted.completion;

    expect(authorize).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
