import { ProviderError } from '@ctr/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  probeProviderCapabilitiesWithCompletion,
  VertexAnthropicProviderAdapter,
} from '../src/index.js';

const MODEL = 'claude-sonnet-4-6';
const PROVIDER = 'vertex-anthropic';
const PROJECT = 'example-project';
const REGION = 'us-east5';
const BASE_URL = `https://${REGION}-aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/${REGION}/publishers/anthropic/models/${MODEL}`;
const INVOKE_URL = `${BASE_URL}:rawPredict`;
const STREAM_URL = `${BASE_URL}:streamRawPredict`;

const encoder = new TextEncoder();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sseEvent(type: string, data: object): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

function structuredMessage(): string {
  return JSON.stringify({
    id: 'msg-1',
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content: [{ type: 'text', text: '{"verdict":"ok"}' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 2, output_tokens: 3 },
  });
}

function partialStreamPrefix(): string {
  return (
    sseEvent('message_start', {
      message: {
        id: 'msg-1',
        type: 'message',
        role: 'assistant',
        model: MODEL,
        content: [],
        stop_reason: null,
        usage: { input_tokens: 2, output_tokens: 0 },
      },
    }) + sseEvent('content_block_start', { index: 0, content_block: { type: 'text', text: 'ok' } })
  );
}

function fullStreamText(): string {
  return (
    partialStreamPrefix() +
    sseEvent('content_block_stop', { index: 0 }) +
    sseEvent('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }) +
    sseEvent('message_stop', {})
  );
}

function createControlledStream(options: {
  initialChunk?: string;
  onPullStarted: () => void;
  onCancelStarted: () => void;
  cancelGate: Promise<void>;
}): ReadableStream<Uint8Array> {
  let sentInitial = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (options.initialChunk !== undefined && !sentInitial) {
        sentInitial = true;
        controller.enqueue(encoder.encode(options.initialChunk));
        return;
      }
      options.onPullStarted();
    },
    async cancel() {
      options.onCancelStarted();
      await options.cancelGate;
    },
  });
}

function createAdapter(authorize: () => Promise<void> = async () => {}) {
  return new VertexAnthropicProviderAdapter({
    project: PROJECT,
    region: REGION,
    accessToken: 'synthetic-token',
    authorize,
  });
}

function assertPinnedVertexRequest(url: string, init: RequestInit | undefined, stream: boolean) {
  expect(url).toBe(stream ? STREAM_URL : INVOKE_URL);
  expect(init?.redirect).toBe('error');
  expect(init?.headers).toMatchObject({
    authorization: 'Bearer synthetic-token',
    'content-type': 'application/json',
    accept: stream ? 'text/event-stream' : 'application/json',
  });
  const body = JSON.parse(init?.body as string) as Record<string, unknown>;
  expect(body).toMatchObject({
    anthropic_version: 'vertex-2023-10-16',
    stream,
  });
  expect(body).not.toHaveProperty('model');
}

async function flushMicrotasks(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Vertex Anthropic probe interruption with completion', () => {
  it('completes a synthetic control probe with pinned region and route identity', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const authorize = vi.fn(async () => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        const body = JSON.parse(init?.body as string) as { stream: boolean };
        return body.stream
          ? new Response(fullStreamText(), { headers: { 'content-type': 'text/event-stream' } })
          : new Response(structuredMessage(), { headers: { 'content-type': 'application/json' } });
      }),
    );

    const { result, completion } = probeProviderCapabilitiesWithCompletion(
      createAdapter(authorize),
      MODEL,
    );
    const receipt = await result;
    await completion;

    expect(receipt).toMatchObject({
      profile: 'ctr-provider-text-json/v1',
      evidence: 'adapter-invocation',
      provider: PROVIDER,
      model: MODEL,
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
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(2);
    assertPinnedVertexRequest(calls[0]!.url, calls[0]!.init, false);
    assertPinnedVertexRequest(calls[1]!.url, calls[1]!.init, true);
  });

  it('cancels while waiting for invocation data without a receipt and drains owned cleanup', async () => {
    const pullStarted = deferred<void>();
    const cancelStarted = deferred<void>();
    const releaseCancel = deferred<void>();
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return new Response(
          createControlledStream({
            onPullStarted: () => pullStarted.resolve(),
            onCancelStarted: () => cancelStarted.resolve(),
            cancelGate: releaseCancel.promise,
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const controller = new AbortController();
    const { result, completion } = probeProviderCapabilitiesWithCompletion(
      createAdapter(),
      MODEL,
      controller.signal,
    );
    let completionSettled = false;
    void completion.then(() => {
      completionSettled = true;
    });

    await pullStarted.promise;
    controller.abort();

    const error = await result.then(
      () => {
        throw new Error('cancelled probe unexpectedly produced a receipt');
      },
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ provider: PROVIDER, kind: 'cancelled' });

    await cancelStarted.promise;
    await flushMicrotasks();
    expect(completionSettled).toBe(false);

    releaseCancel.resolve();
    await completion;
    expect(completionSettled).toBe(true);

    expect(calls).toHaveLength(1);
    assertPinnedVertexRequest(calls[0]!.url, calls[0]!.init, false);
  });

  it('cancels after receiving a partial streaming event without a receipt and drains owned cleanup', async () => {
    const streamWaitStarted = deferred<void>();
    const cancelStarted = deferred<void>();
    const releaseCancel = deferred<void>();
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        const body = JSON.parse(init?.body as string) as { stream: boolean };
        if (!body.stream) {
          return new Response(structuredMessage(), {
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          createControlledStream({
            initialChunk: partialStreamPrefix(),
            onPullStarted: () => streamWaitStarted.resolve(),
            onCancelStarted: () => cancelStarted.resolve(),
            cancelGate: releaseCancel.promise,
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }),
    );

    const controller = new AbortController();
    const { result, completion } = probeProviderCapabilitiesWithCompletion(
      createAdapter(),
      MODEL,
      controller.signal,
    );
    let completionSettled = false;
    void completion.then(() => {
      completionSettled = true;
    });

    await streamWaitStarted.promise;
    controller.abort();

    const error = await result.then(
      () => {
        throw new Error('cancelled probe unexpectedly produced a receipt');
      },
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ provider: PROVIDER, kind: 'cancelled' });

    await cancelStarted.promise;
    await flushMicrotasks();
    expect(completionSettled).toBe(false);

    releaseCancel.resolve();
    await completion;
    expect(completionSettled).toBe(true);

    expect(calls).toHaveLength(2);
    assertPinnedVertexRequest(calls[0]!.url, calls[0]!.init, false);
    assertPinnedVertexRequest(calls[1]!.url, calls[1]!.init, true);
  });

  it('keeps the vertex-anthropic route identity after attempted relabeling during interruption', async () => {
    const adapter = createAdapter();
    Reflect.set(adapter, 'provider', 'anthropic');
    expect(Object.getOwnPropertyDescriptor(adapter, 'provider')).toMatchObject({
      value: PROVIDER,
      writable: false,
      configurable: false,
    });

    const pullStarted = deferred<void>();
    const cancelStarted = deferred<void>();
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return new Response(
          createControlledStream({
            onPullStarted: () => pullStarted.resolve(),
            onCancelStarted: () => cancelStarted.resolve(),
            cancelGate: Promise.resolve(),
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const controller = new AbortController();
    const { result, completion } = probeProviderCapabilitiesWithCompletion(
      adapter,
      MODEL,
      controller.signal,
    );

    await pullStarted.promise;
    controller.abort();

    await expect(result).rejects.toMatchObject({ provider: PROVIDER, kind: 'cancelled' });
    await cancelStarted.promise;
    await completion;

    expect(calls).toHaveLength(1);
    assertPinnedVertexRequest(calls[0]!.url, calls[0]!.init, false);
  });
});
