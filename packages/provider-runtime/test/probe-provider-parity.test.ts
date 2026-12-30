import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ProviderError,
  type ProviderAdapter,
  type ProviderErrorKind,
  type ProviderUsage,
} from '@ctr/core';
import { MockProviderAdapter } from '@ctr/review';
import {
  AnthropicProviderAdapter,
  OpenAIProviderAdapter,
  probeProviderCapabilities,
  probeProviderCapabilitiesWithCompletion,
  VertexAnthropicProviderAdapter,
  type ProviderCapabilityProbe,
} from '../src/index.js';

// Offline fixture parity harness. Every request stays local (in-memory mock or
// owned loopback HTTP server via test-only fetch interception). This does not
// contact live vendors, use real credentials, or attest live conformance.

type ParityProvider = 'mock' | 'anthropic' | 'vertex-anthropic' | 'openai';

const PARITY_PROVIDERS: readonly ParityProvider[] = [
  'mock',
  'anthropic',
  'vertex-anthropic',
  'openai',
];

const STRUCTURED_OK_TEXT = '{"verdict":"ok"}';
const STREAM_OK_TEXT = 'ok';
const STRUCTURED_USAGE: ProviderUsage = { inputTokens: 2, outputTokens: 3 };
const STREAM_USAGE: ProviderUsage = { inputTokens: 4, outputTokens: 5 };
const EXPECTED_TOTAL_USAGE: ProviderUsage = {
  inputTokens: STRUCTURED_USAGE.inputTokens + STREAM_USAGE.inputTokens,
  outputTokens: STRUCTURED_USAGE.outputTokens + STREAM_USAGE.outputTokens,
};

const EXPECTED_CHECKS = [
  'invalid_request_rejection',
  'pre_cancel_rejection',
  'structured_invoke',
  'stream_completion',
] as const;

const EXPECTED_UNSUPPORTED = ['tool_calls'] as const;

const EXPECTED_NOT_EXERCISED = [
  'live_error_conditions',
  'cache_hit',
  'terms_eligibility',
  'retention',
] as const;

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const OPENAI_URL = 'https://api.openai.com/v1/responses';
const VERTEX_PROJECT = 'synthetic-parity-project';
const VERTEX_REGION = 'us-east5';
const SYNTHETIC_API_KEY = 'synthetic-commercial-api-key-for-parity-tests';
const SYNTHETIC_TOKEN = 'synthetic-vertex-token-for-parity-tests';

const MODELS: Readonly<Record<ParityProvider, string>> = {
  mock: 'synthetic-mock-model',
  anthropic: 'claude-sonnet-4-6',
  'vertex-anthropic': 'claude-sonnet-4-6',
  openai: 'synthetic-openai-model',
};

const nativeFetch = globalThis.fetch;
const disposers: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  while (disposers.length) {
    await disposers.pop()!();
  }
});

interface RecordedRequest {
  readonly method: string | undefined;
  readonly path: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: Record<string, unknown>;
}

interface Scenario {
  readonly structuredText?: string;
  readonly streamText?: string;
  readonly interruptStream?: boolean;
  readonly zeroCacheUsage?: boolean;
  readonly structuredToolBlock?: boolean;
}

function jsonResponse(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function anthropicSse(type: string, data: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

function openAISse(events: Array<Record<string, unknown>>): string {
  return events
    .map(
      (event, sequence_number) =>
        `event: ${String(event['type'])}\r\ndata: ${JSON.stringify({ ...event, sequence_number })}\r\n\r\n`,
    )
    .join('');
}

function anthropicMessage(model: string, text: string, usage: Record<string, unknown>) {
  return {
    id: 'msg_parity_fixture',
    type: 'message',
    role: 'assistant',
    model,
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage,
  };
}

function anthropicCacheFields(enabled: boolean): Record<string, number> {
  return enabled ? { cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } : {};
}

function anthropicStreamPayload(
  model: string,
  text: string,
  opts: { interrupt?: boolean; zeroCacheUsage?: boolean },
): string {
  const cacheFields = anthropicCacheFields(Boolean(opts.zeroCacheUsage));
  const prefix =
    anthropicSse('message_start', {
      message: {
        ...anthropicMessage(model, '', {
          input_tokens: STREAM_USAGE.inputTokens,
          output_tokens: 0,
          ...cacheFields,
        }),
        content: [],
        stop_reason: null,
      },
    }) +
    anthropicSse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
    anthropicSse('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
  if (opts.interrupt) return prefix;
  return (
    prefix +
    anthropicSse('content_block_stop', { index: 0 }) +
    anthropicSse('message_delta', {
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: STREAM_USAGE.outputTokens, ...cacheFields },
    }) +
    anthropicSse('message_stop', {})
  );
}

function openAIResponse(model: string, text: string, usage: ProviderUsage) {
  return {
    id: 'resp_parity_fixture',
    object: 'response',
    model,
    status: 'completed',
    error: null,
    incomplete_details: null,
    output: [
      {
        id: 'msg_parity_fixture',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
      total_tokens: usage.inputTokens + usage.outputTokens,
    },
  };
}

function openAIStreamPayload(model: string, text: string, interrupt = false): string {
  const initial = {
    ...openAIResponse(model, '', { inputTokens: 0, outputTokens: 0 }),
    status: 'in_progress',
    output: [],
    usage: null,
  };
  const index = { item_id: 'msg_parity_fixture', output_index: 0, content_index: 0 };
  const part = (value: string) => ({ type: 'output_text', text: value, annotations: [] });
  const item = (value: string, status: string) => ({
    id: 'msg_parity_fixture',
    type: 'message',
    role: 'assistant',
    status,
    content: [part(value)],
  });
  const events: Array<Record<string, unknown>> = [
    { type: 'response.created', response: initial },
    { type: 'response.in_progress', response: initial },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item('', 'in_progress'), content: [] },
    },
    { type: 'response.content_part.added', ...index, part: part('') },
    { type: 'response.output_text.delta', ...index, delta: text },
  ];
  if (interrupt) return openAISse(events);
  return openAISse([
    ...events,
    { type: 'response.output_text.done', ...index, text },
    { type: 'response.content_part.done', ...index, part: part(text) },
    { type: 'response.output_item.done', output_index: 0, item: item(text, 'completed') },
    { type: 'response.completed', response: openAIResponse(model, text, STREAM_USAGE) },
  ]);
}

async function startLoopback(
  expectedUrl: (url: string, body: Record<string, unknown>) => boolean,
  respond: (request: RecordedRequest, response: ServerResponse) => void,
) {
  const requests: RecordedRequest[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const received: RecordedRequest = {
      method: request.method,
      path: request.url,
      headers: request.headers,
      body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
    };
    requests.push(received);
    respond(received, response);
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
  const fetchSpy = vi.fn((url: string | URL | Request, init?: RequestInit) => {
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    expect(expectedUrl(target, parsed)).toBe(true);
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    const urlObj = new URL(target);
    return nativeFetch(`${origin}${urlObj.pathname}`, init);
  });
  vi.stubGlobal('fetch', fetchSpy);
  return { requests, fetchSpy };
}

async function createFixture(
  provider: ParityProvider,
  scenario: Scenario = {},
): Promise<{
  adapter: ProviderAdapter;
  model: string;
  requests: RecordedRequest[];
}> {
  const model = MODELS[provider];
  const structuredText = scenario.structuredText ?? STRUCTURED_OK_TEXT;
  const streamText = scenario.streamText ?? STREAM_OK_TEXT;

  if (provider === 'mock') {
    const requests: RecordedRequest[] = [];
    const adapter = new MockProviderAdapter({
      provider: 'mock',
      respond: (request) => {
        requests.push({
          method: undefined,
          path: undefined,
          headers: {},
          body: {
            model: request.model,
            stream: request.structuredOutput === undefined,
          },
        });
        if (request.structuredOutput) {
          return {
            outcome: 'success',
            text: structuredText,
            finishReason: 'stop',
            usage: STRUCTURED_USAGE,
          };
        }
        return {
          outcome: 'success',
          text: streamText,
          finishReason: 'stop',
          usage: STREAM_USAGE,
          ...(scenario.interruptStream
            ? { streamFailure: { afterChunks: 1, rawError: { status: 503 } } }
            : {}),
        };
      },
    });
    return { adapter, model, requests };
  }

  if (provider === 'anthropic' || provider === 'vertex-anthropic') {
    const vertexPrefix = `https://${VERTEX_REGION}-aiplatform.googleapis.com/v1/projects/${VERTEX_PROJECT}/locations/${VERTEX_REGION}/publishers/anthropic/models/${model}:`;
    const { requests } = await startLoopback(
      (target, body) =>
        provider === 'anthropic'
          ? target === ANTHROPIC_URL
          : target ===
            `${vertexPrefix}${body['stream'] === true ? 'streamRawPredict' : 'rawPredict'}`,
      (request, response) => {
        const isStream = request.body['stream'] === true;
        if (!isStream) {
          if (scenario.structuredToolBlock) {
            jsonResponse(response, {
              ...anthropicMessage(model, '', {
                input_tokens: STRUCTURED_USAGE.inputTokens,
                output_tokens: STRUCTURED_USAGE.outputTokens,
              }),
              content: [{ type: 'tool_use', id: 'toolu_parity', name: 'probe_tool', input: {} }],
              stop_reason: 'tool_use',
            });
            return;
          }
          jsonResponse(
            response,
            anthropicMessage(model, structuredText, {
              input_tokens: STRUCTURED_USAGE.inputTokens,
              output_tokens: STRUCTURED_USAGE.outputTokens,
              ...anthropicCacheFields(Boolean(scenario.zeroCacheUsage)),
            }),
          );
          return;
        }
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        response.end(
          anthropicStreamPayload(model, streamText, {
            interrupt: Boolean(scenario.interruptStream),
            zeroCacheUsage: Boolean(scenario.zeroCacheUsage),
          }),
        );
      },
    );
    const adapter =
      provider === 'anthropic'
        ? new AnthropicProviderAdapter({
            apiKey: SYNTHETIC_API_KEY,
            authorize: async () => {},
          })
        : new VertexAnthropicProviderAdapter({
            project: VERTEX_PROJECT,
            region: VERTEX_REGION,
            accessToken: SYNTHETIC_TOKEN,
            authorize: async () => {},
          });
    return { adapter, model, requests };
  }

  const { requests } = await startLoopback(
    (target) => target === OPENAI_URL,
    (request, response) => {
      const isStream = request.body['stream'] === true;
      if (!isStream) {
        if (scenario.structuredToolBlock) {
          jsonResponse(response, {
            ...openAIResponse(model, '', STRUCTURED_USAGE),
            output: [
              {
                id: 'fc_parity',
                type: 'function_call',
                call_id: 'call_parity',
                name: 'probe_tool',
                arguments: '{}',
                status: 'completed',
              },
            ],
          });
          return;
        }
        jsonResponse(response, openAIResponse(model, structuredText, STRUCTURED_USAGE));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      response.end(openAIStreamPayload(model, streamText, Boolean(scenario.interruptStream)));
    },
  );
  const adapter = new OpenAIProviderAdapter({
    apiKey: SYNTHETIC_API_KEY,
    model,
    authorize: async () => {},
  });
  return { adapter, model, requests };
}

function commonFields(receipt: ProviderCapabilityProbe) {
  return {
    profile: receipt.profile,
    evidence: receipt.evidence,
    checks: receipt.checks,
    unsupported: receipt.unsupported,
    notExercised: receipt.notExercised,
    usage: receipt.usage,
  };
}

describe('provider capability probe fixture parity', () => {
  it('produces identical common receipt fields and usage totals while preserving provider identities', async () => {
    const receipts: ProviderCapabilityProbe[] = [];

    for (const provider of PARITY_PROVIDERS) {
      const { adapter, model, requests } = await createFixture(provider);
      const receipt = await probeProviderCapabilities(adapter, model);
      receipts.push(receipt);

      expect(receipt.provider).toBe(provider);
      expect(receipt.model).toBe(model);
      expect(Number.isNaN(Date.parse(receipt.checkedAt))).toBe(false);
      // Both negative checks (invalid request, pre-cancellation) run before transport.
      expect(requests).toHaveLength(2);
      expect(commonFields(receipt)).toEqual({
        profile: 'ctr-provider-text-json/v1',
        evidence: 'adapter-invocation',
        checks: EXPECTED_CHECKS,
        unsupported: EXPECTED_UNSUPPORTED,
        notExercised: EXPECTED_NOT_EXERCISED,
        usage: EXPECTED_TOTAL_USAGE,
      });

      vi.unstubAllGlobals();
      while (disposers.length) await disposers.pop()!();
    }

    expect(receipts.map((item) => item.provider)).toEqual(PARITY_PROVIDERS);
    for (const receipt of receipts.slice(1)) {
      expect(commonFields(receipt)).toEqual(commonFields(receipts[0]!));
    }
  });

  it.each(PARITY_PROVIDERS)(
    '%s returns matching receipt and drains completion through probeProviderCapabilitiesWithCompletion',
    async (provider) => {
      const { adapter, model, requests } = await createFixture(provider);
      const { result, completion } = probeProviderCapabilitiesWithCompletion(adapter, model);
      const receipt = await result;
      await completion;

      expect(requests).toHaveLength(2);
      expect(receipt).toMatchObject({
        provider,
        model,
        profile: 'ctr-provider-text-json/v1',
        evidence: 'adapter-invocation',
        checks: EXPECTED_CHECKS,
        unsupported: EXPECTED_UNSUPPORTED,
        notExercised: EXPECTED_NOT_EXERCISED,
        usage: EXPECTED_TOTAL_USAGE,
      });
    },
  );

  it.each(PARITY_PROVIDERS)(
    '%s rejects malformed structured output without returning a passing receipt',
    async (provider) => {
      const { adapter, model } = await createFixture(provider, {
        structuredText: '{"verdict":"unexpected"}',
      });
      await expect(probeProviderCapabilities(adapter, model)).rejects.toMatchObject({
        provider,
        kind: 'output_invalid' satisfies ProviderErrorKind,
      });
    },
  );

  it.each(PARITY_PROVIDERS)(
    '%s rejects empty structured completion without returning a passing receipt',
    async (provider) => {
      const { adapter, model } = await createFixture(provider, {
        structuredText: '',
      });
      await expect(probeProviderCapabilities(adapter, model)).rejects.toBeInstanceOf(ProviderError);
    },
  );

  it.each(PARITY_PROVIDERS)(
    '%s rejects empty stream completion without returning a passing receipt',
    async (provider) => {
      const { adapter, model } = await createFixture(provider, {
        streamText: '',
      });
      await expect(probeProviderCapabilities(adapter, model)).rejects.toMatchObject({
        provider,
        kind: 'output_invalid' satisfies ProviderErrorKind,
      });
    },
  );

  it.each(PARITY_PROVIDERS)(
    '%s rejects interrupted streaming without returning a passing receipt',
    async (provider) => {
      const { adapter, model } = await createFixture(provider, {
        interruptStream: true,
      });
      const expectedKind: ProviderErrorKind =
        provider === 'mock' ? 'unavailable' : 'output_invalid';
      const outcome = probeProviderCapabilitiesWithCompletion(adapter, model);
      await expect(outcome.result).rejects.toMatchObject({
        provider,
        kind: expectedKind,
      });
      await outcome.completion;
    },
  );

  it.each(['anthropic', 'vertex-anthropic'] as const)(
    '%s accepts explicit zero cache usage components and keeps uncached totals',
    async (provider) => {
      const { adapter, model, requests } = await createFixture(provider, {
        zeroCacheUsage: true,
      });
      const receipt = await probeProviderCapabilities(adapter, model);

      expect(requests).toHaveLength(2);
      expect(receipt).toMatchObject({
        provider,
        model,
        profile: 'ctr-provider-text-json/v1',
        unsupported: EXPECTED_UNSUPPORTED,
        usage: EXPECTED_TOTAL_USAGE,
      });
    },
  );

  it.each(['anthropic', 'vertex-anthropic', 'openai'] as const)(
    '%s rejects provider tool-call payloads and keeps tool_calls explicitly unsupported',
    async (provider) => {
      const { adapter, model } = await createFixture(provider, {
        structuredToolBlock: true,
      });
      await expect(probeProviderCapabilities(adapter, model)).rejects.toMatchObject({
        provider,
        kind: 'output_invalid' satisfies ProviderErrorKind,
      });
    },
  );
});
