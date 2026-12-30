import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelRegistryStore, RegistryProbeInput, RegistrySelection } from '@ctr/db';
import {
  AnthropicProviderAdapter,
  getAnthropicTextModelProfile,
  OpenAIProviderAdapter,
} from '@ctr/provider-runtime';
import { RegistryRuntime } from '../src/runtime.js';
import {
  hasPrivatePayload,
  PRIVATE_BODY_TEXT,
  PRIVATE_TOOL_ARGUMENTS,
  sse,
} from './support/native-probe-tool-fixtures.js';

const TENANT = '10000000-0000-4000-8000-000000000001';
const CONNECTION = '20000000-0000-4000-8000-000000000001';
const MODEL = '30000000-0000-4000-8000-000000000001';
const KEY = 'synthetic-native-probe-key';
const VAULT = 'vault://synthetic/native-probe-key';
const CONTRACT = { version: 'synthetic-native-probe/v1', sha256: `sha256:${'c'.repeat(64)}` };
const REFERENCE = { modelId: MODEL, modelVersion: 1 } as const;
const aliases = { anthropic: 'claude-sonnet-4-6', openai: 'ctr-synthetic-openai-v1' } as const;
type Provider = keyof typeof aliases;
type Phase = 'structured' | 'stream' | 'plain';

afterEach(() => vi.unstubAllGlobals());

function selection(provider: Provider): RegistrySelection {
  const fingerprint = `sha256:${createHash('sha256').update(`ctr-independent-provider/v1:${provider}`).digest('hex')}`;
  return {
    connection: {
      id: CONNECTION,
      version: 1,
      providerId: provider,
      endpointOrigin:
        provider === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com',
      vaultReference: VAULT,
      providerFingerprint: fingerprint,
      enabled: true,
      revoked: false,
    },
    model: {
      id: MODEL,
      version: 1,
      connectionId: CONNECTION,
      connectionVersion: 1,
      modelAlias: aliases[provider],
      capabilities: { streaming: true, structuredOutput: true },
      contextWindow: 4096,
      maxOutputTokens: 128,
      promptCompatibility: 'plain-text/v1',
      enabled: true,
      health: { status: 'unknown', checkedAt: null, validUntil: null },
    },
    activationReview: {
      id: '40000000-0000-4000-8000-000000000001',
      tenantId: TENANT,
      connectionId: CONNECTION,
      connectionVersion: 1,
      providerFingerprint: fingerprint,
      contractVersion: CONTRACT.version,
      contractSha256: CONTRACT.sha256,
      documentUrl: 'https://terms.invalid/synthetic-only',
      reviewedBy: 'synthetic-test-owner',
      reviewedAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      decision: 'approved',
      revokedAt: null,
    },
  };
}

function registry(provider: Provider) {
  let selected = selection(provider);
  const records: Array<{ tenantId: string; input: RegistryProbeInput }> = [];
  const unused = async (): Promise<never> => {
    throw new Error('unexpected registry operation');
  };
  const recordProbe = vi.fn(async (tenantId: string, input: RegistryProbeInput) => {
    records.push({ tenantId, input });
    selected = {
      ...selected,
      model: {
        ...selected.model,
        health: {
          status: input.outcome === 'passed' ? 'healthy' : 'unhealthy',
          checkedAt: input.checkedAt,
          validUntil: new Date(Date.parse(input.checkedAt) + 300_000).toISOString(),
        },
      },
    };
  });
  const store: ModelRegistryStore = {
    getSelection: async () => structuredClone(selected),
    recordProbe,
    listProbes: unused,
    recordHealth: unused,
    registerConnection: unused,
    registerModel: unused,
    setConnectionEnabled: unused,
    revokeConnection: unused,
    setModelEnabled: unused,
  };
  const runtime = new RegistryRuntime({
    store,
    timeoutMs: 30_000,
    providers: [
      {
        providerId: provider,
        endpointOrigin:
          provider === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com',
        requiresCredential: true,
        activationContract: CONTRACT,
        modelProfile:
          provider === 'openai'
            ? (alias) =>
                alias === aliases.openai
                  ? { profile: 'synthetic-fixed-text/v1', modelId: alias }
                  : undefined
            : (alias) => {
                const profile = getAnthropicTextModelProfile(alias);
                return profile ? { profile: profile.profile, modelId: alias } : undefined;
              },
        createAdapter: async (_connection, credential, _signal, context) => {
          if (credential !== KEY) throw new Error('synthetic credential unavailable');
          return provider === 'anthropic'
            ? new AnthropicProviderAdapter({ apiKey: credential, authorize: context.authorize })
            : new OpenAIProviderAdapter({
                apiKey: credential,
                model: aliases.openai,
                authorize: context.authorize,
              });
        },
      },
    ],
    resolveCredential: async (reference) => {
      if (reference !== VAULT) throw new Error('unexpected credential');
      return KEY;
    },
  });
  return { runtime, records, recordProbe, read: () => structuredClone(selected) };
}

function anthropicMessage(content: unknown[], stop: string | null = 'end_turn') {
  return {
    id: 'msg_probe',
    type: 'message',
    role: 'assistant',
    model: aliases.anthropic,
    content,
    stop_reason: stop,
    usage: { input_tokens: 2, output_tokens: 3 },
  };
}
function openaiMessage(text: string, extra: Record<string, unknown> = {}) {
  return {
    id: 'resp_probe',
    object: 'response',
    model: aliases.openai,
    status: 'completed',
    error: null,
    incomplete_details: null,
    output: [
      {
        id: 'msg_probe',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
    ...extra,
  };
}
const privateTool = {
  id: 'call_probe',
  type: 'function_call',
  name: 'secret_tool',
  arguments: PRIVATE_TOOL_ARGUMENTS,
};

function mockVendor(provider: Provider, bad: 'structured' | 'stream' | undefined) {
  const requests: Phase[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const phase: Phase =
      body['stream'] === true
        ? 'stream'
        : provider === 'anthropic'
          ? body['output_config']
            ? 'structured'
            : 'plain'
          : (body['text'] as { format?: { type?: string } }).format?.type === 'json_schema'
            ? 'structured'
            : 'plain';
    requests.push(phase);
    if (provider === 'anthropic') {
      if (phase === 'stream') {
        const events: Record<string, unknown>[] = [
          { type: 'message_start', message: anthropicMessage([], null) },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
          { type: 'content_block_stop', index: 0 },
        ];
        if (bad === 'stream')
          events.push({
            type: 'content_block_start',
            index: 1,
            content_block: {
              type: 'tool_use',
              id: 'call_probe',
              name: 'secret_tool',
              input: { arguments: PRIVATE_TOOL_ARGUMENTS },
            },
          });
        events.push(
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 3 },
          },
          { type: 'message_stop' },
        );
        return sse(events);
      }
      const content =
        bad === 'structured' && phase === 'structured'
          ? [
              {
                type: 'tool_use',
                id: 'call_probe',
                name: 'secret_tool',
                input: { arguments: PRIVATE_TOOL_ARGUMENTS },
              },
            ]
          : [
              {
                type: 'text',
                text: phase === 'structured' ? '{"verdict":"ok"}' : PRIVATE_BODY_TEXT,
              },
            ];
      return Response.json(anthropicMessage(content));
    }
    if (phase === 'stream') {
      const initial = openaiMessage('', { status: 'in_progress', output: [], usage: null });
      const events: Record<string, unknown>[] = [
        { type: 'response.created', response: initial },
        { type: 'response.in_progress', response: initial },
        ...(bad === 'stream'
          ? [{ type: 'response.output_item.added', output_index: 0, item: privateTool }]
          : []),
      ];
      if (bad !== 'stream') {
        const index = { item_id: 'msg_probe', output_index: 0, content_index: 0 };
        const part = { type: 'output_text', text: 'ok', annotations: [] };
        events.push({
          type: 'response.output_item.added',
          output_index: 0,
          item: {
            id: 'msg_probe',
            type: 'message',
            role: 'assistant',
            status: 'in_progress',
            content: [],
          },
        });
        events.push(
          { type: 'response.content_part.added', ...index, part: { ...part, text: '' } },
          { type: 'response.output_text.delta', ...index, delta: 'ok' },
          { type: 'response.output_text.done', ...index, text: 'ok' },
          { type: 'response.content_part.done', ...index, part },
          {
            type: 'response.output_item.done',
            output_index: 0,
            item: {
              id: 'msg_probe',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [part],
            },
          },
          { type: 'response.completed', response: openaiMessage('ok') },
        );
      }
      return sse(events);
    }
    if (bad === 'structured' && phase === 'structured')
      return Response.json({ ...openaiMessage(''), output: [privateTool] });
    return Response.json(
      openaiMessage(phase === 'structured' ? '{"verdict":"ok"}' : PRIVATE_BODY_TEXT),
    );
  });
  return requests;
}

const plain = {
  promptCompatibility: 'plain-text/v1',
  messages: [{ role: 'user', content: 'synthetic' }],
} as const;

describe('native text probe tool refusal', () => {
  for (const provider of ['anthropic', 'openai'] as const) {
    it(`${provider}: rejects a tool in structured output and does not admit the failed revision`, async () => {
      const requests = mockVendor(provider, 'structured');
      const state = registry(provider);
      const error = await state.runtime.probe(TENANT, REFERENCE).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ reason: 'invocation_failed' });
      expect(requests).toEqual(['structured']);
      expect(state.records.map(({ input }) => input.outcome)).toEqual(['failed']);
      expect(state.read().model.health.status).toBe('unhealthy');
      expect(hasPrivatePayload(error)).toBe(false);
      await expect(state.runtime.invoke(TENANT, REFERENCE, plain)).rejects.toMatchObject({
        reason: 'unhealthy',
      });
      expect(requests).toEqual(['structured']);
      expect(hasPrivatePayload(state.records)).toBe(false);
    });

    it(`${provider}: rejects a streamed tool after structured text and sanitizes diagnostics`, async () => {
      const requests = mockVendor(provider, 'stream');
      const state = registry(provider);
      const error = await state.runtime.probe(TENANT, REFERENCE).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ reason: 'invocation_failed' });
      expect(requests).toEqual(['structured', 'stream']);
      expect(state.records.map(({ input }) => [input.outcome, input.usage])).toEqual([
        ['failed', null],
      ]);
      expect(state.read().model.health.status).toBe('unhealthy');
      await expect(state.runtime.invoke(TENANT, REFERENCE, plain)).rejects.toMatchObject({
        reason: 'unhealthy',
      });
      expect(requests).toEqual(['structured', 'stream']);
      expect(hasPrivatePayload(error)).toBe(false);
      expect(JSON.stringify(error)).not.toContain(PRIVATE_BODY_TEXT);
      expect(JSON.stringify(error)).not.toContain(PRIVATE_TOOL_ARGUMENTS);
    });

    it(`${provider}: admits a text-only control after a passing probe`, async () => {
      const requests = mockVendor(provider, undefined);
      const state = registry(provider);
      await state.runtime.probe(TENANT, REFERENCE);
      await expect(state.runtime.invoke(TENANT, REFERENCE, plain)).resolves.toMatchObject({
        text: PRIVATE_BODY_TEXT,
      });
      expect(requests).toEqual(['structured', 'stream', 'plain']);
      expect(state.records.map(({ input }) => input.outcome)).toEqual(['passed']);
      expect(state.read().model.health.status).toBe('healthy');
    });
  }
});
