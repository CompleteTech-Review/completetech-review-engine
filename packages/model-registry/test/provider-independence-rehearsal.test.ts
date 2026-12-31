import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi, afterEach, beforeAll, afterAll } from 'vitest';
import type { ModelRegistryStore, RegistryProbeInput, RegistrySelection } from '@ctr/db';
import { OpenAIProviderAdapter } from '@ctr/provider-runtime';
import { createAnthropicRegistryRuntime } from '../src/anthropic-runtime.js';
import { RegistryRuntime } from '../src/runtime.js';
import {
  validatePinnedTierCapabilities,
  type TrustedPinnedTierAlias,
} from '../src/pinned-tier-capabilities.js';
import { tierInventoryKey, type TierReadbackSnapshot } from '../src/tier-readback.js';

const tenant = 'offline-rehearsal';
const keys = { anthropic: 'synthetic-anthropic-key', openai: 'synthetic-openai-key' } as const;
const fingerprints = Object.fromEntries(
  ['anthropic', 'openai', 'mock'].map((name) => [
    name,
    `sha256:${createHash('sha256').update(`ctr-independent-provider/v1:${name}`).digest('hex')}`,
  ]),
) as Record<string, string>;
const contract = { version: 'rehearsal/v1', sha256: `sha256:${'c'.repeat(64)}` };
const anthroAlias = 'claude-sonnet-4-6';
const openaiAlias = 'ctr-synthetic-openai-v1';
afterEach(() => vi.unstubAllGlobals());
let credentialFile: string;
let credentialDirectory: string;
beforeAll(async () => {
  credentialDirectory = await mkdtemp(join(tmpdir(), 'ctr-provider-rehearsal-'));
  credentialFile = join(credentialDirectory, 'anthropic-key');
  await writeFile(credentialFile, keys.anthropic, { mode: 0o600 });
});
afterAll(async () => rm(credentialDirectory, { recursive: true, force: true }));

function selection(
  provider: 'anthropic' | 'openai',
  modelId: string,
  version: number,
  alias: string,
  connVersion = 1,
): RegistrySelection {
  const connectionId = `connection-${provider}`;
  const fingerprint = fingerprints[provider]!;
  return {
    connection: {
      id: connectionId,
      version: connVersion,
      providerId: provider,
      endpointOrigin:
        provider === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com',
      vaultReference: `vault://rehearsal/${provider}`,
      providerFingerprint: fingerprint,
      enabled: true,
      revoked: false,
    },
    model: {
      id: modelId,
      version,
      connectionId,
      connectionVersion: connVersion,
      modelAlias: alias,
      capabilities: { streaming: true, structuredOutput: true },
      contextWindow: 4096,
      maxOutputTokens: 128,
      promptCompatibility: 'plain-text/v1',
      enabled: true,
      health: { status: 'unknown', checkedAt: null, validUntil: null },
    },
    activationReview: {
      id: `review-${provider}`,
      tenantId: tenant,
      connectionId,
      connectionVersion: connVersion,
      providerFingerprint: fingerprint,
      contractVersion: contract.version,
      contractSha256: contract.sha256,
      documentUrl: 'https://terms.invalid/offline',
      reviewedBy: 'synthetic-test-owner',
      reviewedAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      decision: 'approved',
      revokedAt: null,
    },
  };
}

function state(initial: RegistrySelection, provider: 'anthropic' | 'openai') {
  let current = initial;
  const observations: Array<{
    tenant: string;
    connectionId: string;
    connectionVersion: number;
    input: RegistryProbeInput;
  }> = [];
  const recordProbe = vi.fn(async (who: string, input: RegistryProbeInput) => {
    observations.push({
      tenant: who,
      connectionId: current.connection.id,
      connectionVersion: current.connection.version,
      input,
    });
    current = {
      ...current,
      model: {
        ...current.model,
        health: {
          status: input.outcome === 'passed' ? 'healthy' : 'unhealthy',
          checkedAt: input.checkedAt,
          validUntil: new Date(Date.parse(input.checkedAt) + 300_000).toISOString(),
        },
      },
    };
  });
  const unused = async (): Promise<never> => {
    throw new Error('unexpected store operation');
  };
  const store: ModelRegistryStore = {
    getSelection: async () => structuredClone(current),
    recordProbe,
    listProbes: unused,
    recordHealth: unused,
    registerConnection: unused,
    registerModel: unused,
    setConnectionEnabled: unused,
    revokeConnection: unused,
    setModelEnabled: unused,
  };
  const runtime =
    provider === 'anthropic'
      ? createAnthropicRegistryRuntime(store, {
          contractVersion: contract.version,
          contractSha256: contract.sha256,
          credentialReference: initial.connection.vaultReference,
          credentialFile,
        })
      : new RegistryRuntime({
          store,
          timeoutMs: 30_000,
          providers: [
            {
              providerId: 'openai',
              endpointOrigin: 'https://api.openai.com',
              requiresCredential: true,
              activationContract: contract,
              modelProfile: (alias) =>
                alias === initial.model.modelAlias
                  ? { profile: 'synthetic-fixed-text/v1', modelId: alias }
                  : undefined,
              createAdapter: async (_connection, credential, _signal, context) => {
                if (credential !== keys.openai) throw new Error('bad synthetic credential');
                return new OpenAIProviderAdapter({
                  apiKey: credential,
                  model: openaiAlias,
                  authorize: context.authorize,
                });
              },
            },
          ],
          resolveCredential: async () => keys.openai,
        });
  return { runtime, observations };
}

function probeVendor(provider: 'anthropic' | 'openai', fail = false) {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as {
      stream?: boolean;
      output_config?: unknown;
      text?: { format?: { type?: string } };
    };
    const streaming = Boolean(body.stream);
    const structured =
      provider === 'anthropic'
        ? Boolean(body.output_config)
        : body.text?.format?.type === 'json_schema';
    const failed = fail && structured;
    if (provider === 'anthropic') {
      expect(url).toBe('https://api.anthropic.com/v1/messages');
      expect(new Headers(init.headers).get('x-api-key')).toBe(keys.anthropic);
      if (failed) return new Response('{}', { status: 529 });
      const message = {
        id: 'msg_offline',
        type: 'message',
        role: 'assistant',
        model: anthroAlias,
        content: [{ type: 'text', text: structured ? '{"verdict":"ok"}' : 'ok' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 2, output_tokens: 3 },
      };
      return streaming
        ? new Response(
            `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 2, output_tokens: 0 } } })}\n\nevent: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\nevent: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n`,
            { headers: { 'content-type': 'text/event-stream' } },
          )
        : Response.json(message);
    }
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${keys.openai}`);
    const part = (text: string) => ({ type: 'output_text', text, annotations: [] });
    const item = (text: string) => ({
      id: 'msg_offline',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [part(text)],
    });
    const response = {
      id: 'resp_offline',
      object: 'response',
      model: openaiAlias,
      status: 'completed',
      error: null,
      incomplete_details: null,
      output: [item(structured ? '{"verdict":"ok"}' : 'ok')],
      usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
    };
    if (failed) return new Response('{}', { status: 529 });
    if (!streaming) return Response.json(response);
    const index = { item_id: 'msg_offline', output_index: 0, content_index: 0 };
    const events = [
      {
        type: 'response.created',
        response: { ...response, output: [], status: 'in_progress', usage: null },
      },
      {
        type: 'response.in_progress',
        response: { ...response, output: [], status: 'in_progress', usage: null },
      },
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { ...item(''), status: 'in_progress', content: [] },
      },
      { type: 'response.content_part.added', ...index, part: part('') },
      { type: 'response.output_text.delta', ...index, delta: 'ok' },
      { type: 'response.output_text.done', ...index, text: 'ok' },
      { type: 'response.content_part.done', ...index, part: part('ok') },
      { type: 'response.output_item.done', output_index: 0, item: item('ok') },
      { type: 'response.completed', response },
    ];
    return new Response(
      events
        .map(
          (event, sequence_number) =>
            `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`,
        )
        .join(''),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
}

describe('offline provider independence rehearsal', () => {
  it('composes real probe observations with independent pinned identities and rejects unsafe evidence', async () => {
    const deep = selection('anthropic', 'model-deep', 4, anthroAlias, 7);
    const verifier = selection('openai', 'model-verifier', 2, openaiAlias, 3);
    const deepState = state(deep, 'anthropic');
    const verifierState = state(verifier, 'openai');
    probeVendor('anthropic');
    await deepState.runtime.probe(tenant, {
      modelId: deep.model.id,
      modelVersion: deep.model.version,
    });
    probeVendor('openai');
    await verifierState.runtime.probe(tenant, {
      modelId: verifier.model.id,
      modelVersion: verifier.model.version,
    });
    const records = [...deepState.observations, ...verifierState.observations];
    expect(
      records.map(({ input, connectionId, connectionVersion }) => [
        input.modelId,
        input.modelVersion,
        connectionId,
        connectionVersion,
        input.outcome,
      ]),
    ).toEqual([
      ['model-deep', 4, 'connection-anthropic', 7, 'passed'],
      ['model-verifier', 2, 'connection-openai', 3, 'passed'],
    ]);

    const members = [
      {
        tier: 'deep',
        id: deep.model.id,
        version: 4,
        identity: 'identity-deep',
        provider: 'anthropic',
        alias: anthroAlias,
      },
      {
        tier: 'verifier',
        id: verifier.model.id,
        version: 2,
        identity: 'identity-verifier',
        provider: 'openai',
        alias: openaiAlias,
      },
    ];
    const aliases = new Map<string, TrustedPinnedTierAlias>();
    for (const member of members) {
      const passed = records.some(
        (record) =>
          record.input.modelId === member.id &&
          record.input.modelVersion === member.version &&
          record.input.outcome === 'passed',
      );
      aliases.set(tierInventoryKey(member.id, member.version), {
        alias: member.alias,
        modelIdentity: member.identity,
        providerFingerprint: fingerprints[member.provider]!,
        capabilities: { streaming: passed, structuredOutput: passed },
      });
    }
    const makeReadback = (extras: typeof members = []) =>
      ({
        tenant,
        tiers: [...members, ...extras].map((member) => ({
          tier: member.tier,
          mappingId: `${member.tier}-map`,
          mappingVersion: 1,
          poolId: `${member.tier}-pool`,
          poolVersion: 1,
          members: [
            {
              modelId: member.id,
              modelVersion: member.version,
              modelIdentity: member.identity,
              providerFingerprint: fingerprints[member.provider]!,
            },
          ],
        })),
      }) satisfies TierReadbackSnapshot;
    const valid = {
      readback: makeReadback(),
      aliases,
      requirements: [
        { tier: 'deep', capabilities: ['streaming', 'structuredOutput'] as const },
        { tier: 'verifier', capabilities: ['streaming', 'structuredOutput'] as const },
      ],
      vendorPairs: [{ first: 'deep', second: 'verifier' }],
    };
    expect(validatePinnedTierCapabilities(valid).tiers).toHaveLength(2);

    const duplicate = {
      tier: 'verifier-copy',
      id: 'model-verifier-copy',
      version: 1,
      identity: 'identity-deep',
      provider: 'openai',
      alias: 'verifier-copy',
    };
    const duplicateInput = {
      ...valid,
      readback: makeReadback([duplicate]),
      aliases: new Map([
        ...aliases,
        [
          tierInventoryKey(duplicate.id, duplicate.version),
          {
            alias: duplicate.alias,
            modelIdentity: duplicate.identity,
            providerFingerprint: fingerprints[duplicate.provider]!,
            capabilities: { streaming: true, structuredOutput: true },
          },
        ],
      ]),
      requirements: [
        ...valid.requirements,
        { tier: duplicate.tier, capabilities: ['streaming'] as const },
      ],
    };
    expect(() => validatePinnedTierCapabilities(duplicateInput)).toThrow();
    const fallback = {
      tier: 'deep',
      id: 'model-deep-fallback',
      version: 1,
      identity: 'identity-deep-fallback',
      provider: 'anthropic',
      alias: 'deep-fallback',
    };
    const fallbackInput = {
      ...valid,
      readback: {
        ...makeReadback(),
        tiers: makeReadback().tiers.map((tier) =>
          tier.tier === 'verifier'
            ? {
                ...tier,
                members: [
                  ...tier.members,
                  {
                    modelId: fallback.id,
                    modelVersion: fallback.version,
                    modelIdentity: fallback.identity,
                    providerFingerprint: fingerprints.anthropic!,
                  },
                ],
              }
            : tier,
        ),
      },
      aliases: new Map([
        ...aliases,
        [
          tierInventoryKey(fallback.id, fallback.version),
          {
            alias: fallback.alias,
            modelIdentity: fallback.identity,
            providerFingerprint: fingerprints.anthropic!,
            capabilities: { streaming: true, structuredOutput: true },
          },
        ],
      ]),
    };
    expect(() => validatePinnedTierCapabilities(fallbackInput)).toThrow();
    const stale = {
      ...valid,
      readback: {
        ...makeReadback(),
        tiers: makeReadback().tiers.map((tier) =>
          tier.tier === 'deep'
            ? { ...tier, members: [{ ...tier.members[0]!, modelVersion: 5 }] }
            : tier,
        ),
      },
    };
    expect(() => validatePinnedTierCapabilities(stale)).toThrow(/Missing alias data/);

    const failed = selection('anthropic', 'model-failed', 1, anthroAlias, 8);
    const failedState = state(failed, 'anthropic');
    probeVendor('anthropic', true);
    await expect(
      failedState.runtime.probe(tenant, {
        modelId: failed.model.id,
        modelVersion: failed.model.version,
      }),
    ).rejects.toMatchObject({ reason: 'invocation_failed' });
    expect(failedState.observations.map(({ input }) => input.outcome)).toEqual(['failed']);
    const missingPass = {
      ...valid,
      readback: {
        ...makeReadback(),
        tiers: [
          ...makeReadback().tiers,
          {
            tier: 'mock',
            mappingId: 'mock-map',
            mappingVersion: 1,
            poolId: 'mock-pool',
            poolVersion: 1,
            members: [
              {
                modelId: 'model-mock',
                modelVersion: 1,
                modelIdentity: 'identity-mock',
                providerFingerprint: fingerprints.mock!,
              },
            ],
          },
        ],
      },
      requirements: [...valid.requirements, { tier: 'mock', capabilities: ['streaming'] as const }],
    };
    expect(() => validatePinnedTierCapabilities(missingPass)).toThrow(/Missing alias data/);
  });
});
