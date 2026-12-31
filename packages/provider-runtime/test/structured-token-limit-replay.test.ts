import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ProviderError, type ProviderRequest } from '@ctr/core';
import { AnthropicProviderAdapter, OpenAIProviderAdapter } from '../src/index.js';

const anthropicUrl = 'https://api.anthropic.com/v1/messages';
const openaiUrl = 'https://api.openai.com/v1/responses';
const anthropicModel = 'claude-sonnet-4-6';
const model = 'synthetic-owned-model';
const nativeFetch = globalThis.fetch;
const disposers: Array<() => Promise<void>> = [];

const schema = z.object({
  verdict: z.object({
    decision: z.enum(['approve', 'block']),
    detail: z.string(),
  }),
});
const validValue = { verdict: { decision: 'approve' as const, detail: 'bounded fixture' } };
const validText = JSON.stringify(validValue);
const truncatedText = '{"verdict":{"decision":"approve","detail":"RAW_TRUNCATED';
const missingNestedFieldText = '{"verdict":{"decision":"approve"}}';

type ProviderName = 'anthropic' | 'openai';
type Stop = 'limit' | 'normal';
type Payload = 'valid' | 'truncated' | 'missing_nested_field';

function responseBody(provider: ProviderName, stop: Stop, text: string): Record<string, unknown> {
  if (provider === 'anthropic') {
    return {
      id: 'msg_owned_limit_replay',
      type: 'message',
      role: 'assistant',
      model: anthropicModel,
      content: [{ type: 'text', text }],
      stop_reason: stop === 'limit' ? 'max_tokens' : 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 11, output_tokens: stop === 'limit' ? 64 : 8 },
    };
  }
  return {
    id: 'resp_owned_limit_replay',
    object: 'response',
    model,
    status: stop === 'limit' ? 'incomplete' : 'completed',
    error: null,
    incomplete_details: stop === 'limit' ? { reason: 'max_output_tokens' } : null,
    output: [
      {
        id: 'msg_owned_limit_replay',
        type: 'message',
        role: 'assistant',
        status: stop === 'limit' ? 'incomplete' : 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 11,
      output_tokens: stop === 'limit' ? 64 : 8,
      total_tokens: stop === 'limit' ? 75 : 19,
    },
  };
}

function sendJson(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function invoke(provider: ProviderName, stop: Stop, payload: Payload) {
  const text =
    payload === 'valid'
      ? validText
      : payload === 'truncated'
        ? truncatedText
        : missingNestedFieldText;
  const expectedUrl = provider === 'anthropic' ? anthropicUrl : openaiUrl;
  const path = provider === 'anthropic' ? '/v1/messages' : '/v1/responses';
  const requests: Array<Record<string, unknown>> = [];
  const errors: unknown[] = [];
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
      sendJson(response, responseBody(provider, stop, text));
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  disposers.push(async () => {
    await new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    });
    expect(errors).toEqual([]);
  });
  const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
    expect(String(input)).toBe(expectedUrl);
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    return nativeFetch(`${origin}${path}`, init);
  });
  vi.stubGlobal('fetch', fetch);
  const authorize = vi.fn(async () => {});
  const adapter =
    provider === 'anthropic'
      ? new AnthropicProviderAdapter({ apiKey: 'synthetic-owned-api-key', authorize })
      : new OpenAIProviderAdapter({ apiKey: 'synthetic-owned-api-key', model, authorize });
  const request: ProviderRequest<z.infer<typeof schema>> = {
    model: provider === 'anthropic' ? anthropicModel : model,
    messages: [{ role: 'user', content: 'owned token limit replay' }],
    maxOutputTokens: 64,
    structuredOutput: { name: 'bounded_verdict', schema },
  };
  let result: unknown;
  let error: unknown;
  try {
    result = await adapter.invoke(request);
  } catch (caught) {
    error = caught;
  }
  return {
    error,
    result,
    requests,
    fetchCalls: fetch.mock.calls.length,
    authorizeCalls: authorize.mock.calls.length,
  };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const dispose of disposers.splice(0)) await dispose();
});

describe('structured output at provider token limits (owned loopback transports)', () => {
  it.each(['anthropic', 'openai'] as const)(
    '%s validates a complete object at the limit and preserves length and usage',
    async (provider) => {
      const limited = await invoke(provider, 'limit', 'valid');
      expect(limited.error).toBeUndefined();
      expect(limited.result).toMatchObject({
        provider,
        output: validValue,
        text: validText,
        finishReason: 'length',
        usage: { inputTokens: 11, outputTokens: 64 },
      });
      expect(limited.requests).toHaveLength(1);
      expect(limited.fetchCalls).toBe(1);
      expect(limited.authorizeCalls).toBe(1);
      expect(limited.requests[0]).toMatchObject(
        provider === 'anthropic' ? { max_tokens: 64 } : { max_output_tokens: 64 },
      );

      const normal = await invoke(provider, 'normal', 'valid');
      expect(normal.error).toBeUndefined();
      expect(normal.result).toMatchObject({
        provider,
        output: validValue,
        text: validText,
        finishReason: 'stop',
        usage: { inputTokens: 11, outputTokens: 8 },
      });
      expect(normal.requests).toHaveLength(1);
      expect(normal.fetchCalls).toBe(1);
      expect(normal.authorizeCalls).toBe(1);
    },
  );

  it.each([
    ['truncated', truncatedText],
    ['missing_nested_field', missingNestedFieldText],
  ] as const)(
    'rejects %s at the limit without exposing provider text',
    async (payload, rawText) => {
      for (const provider of ['anthropic', 'openai'] as const) {
        const replay = await invoke(provider, 'limit', payload);
        expect(replay.result).toBeUndefined();
        expect(replay.error).toBeInstanceOf(ProviderError);
        expect(replay.error).toMatchObject({ provider, kind: 'output_invalid' });
        expect(JSON.stringify(replay.error)).not.toContain(rawText);
        expect(JSON.stringify(replay.error)).not.toContain('RAW_TRUNCATED');
        expect(replay.requests).toHaveLength(1);
        expect(replay.fetchCalls).toBe(1);
        expect(replay.authorizeCalls).toBe(1);
      }
    },
  );
});
