import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ModelRegistryStore, RegistryProbeInput, RegistrySelection } from '@ctr/db';
import { createAnthropicRegistryRuntime } from '../src/anthropic-runtime.js';

// The shipped Anthropic composition: real runtime, adapter, probe and mounted-key
// resolver. Only the vendor (fetch) and the database are synthetic. Nothing here
// is a live conformance run or a terms approval.
const TENANT = '10000000-0000-4000-8000-000000000001';
const CONNECTION = '20000000-0000-4000-8000-000000000001';
const MODEL = '30000000-0000-4000-8000-000000000001';
const REFERENCE = { modelId: MODEL, modelVersion: 1 } as const;
const ALIAS = 'claude-sonnet-4-6';
const KEY = 'synthetic-conformance-key-not-a-commercial-key';
const VAULT = 'vault://synthetic/conformance-key';
const CONTRACT = { version: 'synthetic-conformance/v1', sha256: `sha256:${'a'.repeat(64)}` };
const FINGERPRINT = `sha256:${createHash('sha256').update('ctr-independent-provider/v1:anthropic').digest('hex')}`;

let directory: string;
let credentialFile: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-conformance-'));
  credentialFile = join(directory, 'key');
  await writeFile(credentialFile, KEY, { mode: 0o600 });
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function approved(): RegistrySelection {
  return {
    connection: {
      id: CONNECTION,
      version: 1,
      providerId: 'anthropic',
      endpointOrigin: 'https://api.anthropic.com',
      vaultReference: VAULT,
      providerFingerprint: FINGERPRINT,
      enabled: true,
      revoked: false,
    },
    model: {
      id: MODEL,
      version: 1,
      connectionId: CONNECTION,
      connectionVersion: 1,
      modelAlias: ALIAS,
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
      providerFingerprint: FINGERPRINT,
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

/** In-memory stand-in; durable receipt behaviour is covered by the PostgreSQL suites. */
function registry(initial = approved(), keyPath = credentialFile) {
  let selection = initial;
  const records: { tenantId: string; input: RegistryProbeInput }[] = [];
  const unused = async (): Promise<never> => {
    throw new Error('unexpected registry operation');
  };
  const recordProbe = vi.fn(async (tenantId: string, input: RegistryProbeInput) => {
    records.push({ tenantId, input });
    selection = {
      ...selection,
      model: {
        ...selection.model,
        health: {
          status: input.outcome === 'passed' ? 'healthy' : 'unhealthy',
          checkedAt: input.checkedAt,
          validUntil: new Date(Date.parse(input.checkedAt) + 300_000).toISOString(),
        },
      },
    };
  });
  const store: ModelRegistryStore = {
    getSelection: async () => structuredClone(selection),
    recordProbe,
    listProbes: unused,
    recordHealth: unused,
    registerConnection: unused,
    registerModel: unused,
    setConnectionEnabled: unused,
    revokeConnection: unused,
    setModelEnabled: unused,
  };
  const runtime = createAnthropicRegistryRuntime(store, {
    contractVersion: CONTRACT.version,
    contractSha256: CONTRACT.sha256,
    credentialReference: VAULT,
    credentialFile: keyPath,
  });
  return {
    runtime,
    records,
    recordProbe,
    revoke: () => {
      selection = {
        ...selection,
        activationReview: {
          ...selection.activationReview!,
          revokedAt: new Date().toISOString(),
        },
      };
    },
  };
}

type Phase = 'structured' | 'stream' | 'plain';

function message(
  content: unknown[],
  stopReason: string | null,
  outputTokens: number,
  usage: Record<string, unknown> = {},
) {
  return {
    id: 'msg_conformance',
    type: 'message',
    role: 'assistant',
    model: ALIAS,
    content,
    stop_reason: stopReason,
    usage: { input_tokens: 2, output_tokens: outputTokens, ...usage },
  };
}

function event(type: string, data: object) {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

function streamReply(
  initialUsage: Record<string, unknown>,
  deltas: readonly { stopReason: string | null; usage: Record<string, unknown> }[],
  text = 'ok',
) {
  return new Response(
    event('message_start', { message: message([], null, 0, initialUsage) }) +
      event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
      event('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }) +
      event('content_block_stop', { index: 0 }) +
      deltas
        .map(({ stopReason, usage }) =>
          event('message_delta', { delta: { stop_reason: stopReason }, usage }),
        )
        .join('') +
      event('message_stop', {}),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

function reply(phase: Phase, text = phase === 'structured' ? '{"verdict":"ok"}' : 'ok') {
  if (phase !== 'stream') return Response.json(message([{ type: 'text', text }], 'end_turn', 3));
  return streamReply({}, [{ stopReason: 'end_turn', usage: { output_tokens: 3 } }], text);
}

function vendor(
  respond: (phase: Phase, signal: AbortSignal) => Response | Promise<Response> = (phase) =>
    reply(phase),
) {
  const requests: Phase[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(new Headers(init.headers).get('x-api-key')).toBe(KEY);
    const body = JSON.parse(String(init.body)) as { stream?: boolean; output_config?: unknown };
    const phase = body.stream ? 'stream' : body.output_config ? 'structured' : 'plain';
    requests.push(phase);
    return respond(phase, init.signal!);
  });
  return requests;
}

describe('Anthropic composition conformance and capability record', () => {
  it('passes the probe, stores the record and admits the model from it', async () => {
    const requests = vendor();
    const { runtime, records } = registry();
    const plain = {
      promptCompatibility: 'plain-text/v1',
      messages: [{ role: 'user', content: 'synthetic' }],
    } as const;
    await expect(runtime.invoke(TENANT, REFERENCE, plain)).rejects.toMatchObject({
      reason: 'unhealthy',
    });
    expect(requests).toEqual([]);

    const receipt = await runtime.probe(TENANT, REFERENCE);

    expect(receipt).toMatchObject({
      profile: 'ctr-provider-text-json/v1',
      evidence: 'adapter-invocation',
      provider: 'anthropic',
      model: ALIAS,
      checks: [
        'invalid_request_rejection',
        'pre_cancel_rejection',
        'structured_invoke',
        'stream_completion',
      ],
      unsupported: ['tool_calls'],
    });
    expect(requests).toEqual(['structured', 'stream']);
    expect(records).toEqual([
      {
        tenantId: TENANT,
        input: {
          ...REFERENCE,
          id: receipt.receiptId,
          checkedAt: receipt.checkedAt,
          outcome: 'passed',
          usage: { inputTokens: 4, outputTokens: 6 },
        },
      },
    ]);
    expect(JSON.stringify([receipt, records])).not.toContain(KEY);
    await expect(runtime.invoke(TENANT, REFERENCE, plain)).resolves.toMatchObject({ text: 'ok' });
  });

  it.each([
    ['no', () => null],
    ['a rejected', () => ({ decision: 'rejected' as const })],
    ['a revoked', () => ({ revokedAt: new Date().toISOString() })],
    ['an expired', () => ({ expiresAt: new Date(Date.now() - 500).toISOString() })],
    ["another tenant's", () => ({ tenantId: '10000000-0000-4000-8000-000000000002' })],
  ])(
    'with %s activation review reads no key, sends nothing and stores nothing',
    async (_name, change) => {
      const requests = vendor();
      const selection = approved();
      const patch = change();
      // A missing key file would surface as credentials_unavailable if it were read.
      const { runtime, recordProbe } = registry(
        {
          ...selection,
          activationReview: patch === null ? null : { ...selection.activationReview!, ...patch },
        },
        join(directory, 'absent'),
      );
      await expect(runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
        reason: 'terms_not_current',
      });
      expect(requests).toEqual([]);
      expect(recordProbe).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a vendor error', 'structured', () => new Response('{}', { status: 529 }), 1],
    ['a wrong verdict', 'structured', () => reply('structured', '{"verdict":"no"}'), 1],
    [
      'a truncated stream',
      'stream',
      () => new Response('', { headers: { 'content-type': 'text/event-stream' } }),
      2,
    ],
  ] as const)('stores a failed record after %s', async (_name, failing, failure, sent) => {
    const requests = vendor((phase) => (phase === failing ? failure() : reply(phase)));
    const { runtime, records } = registry();
    await expect(runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
      reason: 'invocation_failed',
    });
    expect(requests).toHaveLength(sent);
    expect(records.map(({ input }) => [input.outcome, input.usage])).toEqual([['failed', null]]);
  });

  it('does not send the stream request once the review is revoked mid-probe', async () => {
    const state = registry();
    const requests = vendor((phase) => {
      state.revoke();
      return reply(phase);
    });
    await expect(state.runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
      reason: 'invocation_failed',
    });
    expect(requests).toEqual(['structured']);
    expect(state.records.map(({ input }) => input.outcome)).toEqual(['failed']);
  });

  it('stores nothing when the operator cancels during a vendor request', async () => {
    const controller = new AbortController();
    const requests = vendor(
      (_phase, signal) =>
        new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          controller.abort();
        }),
    );
    const { runtime, recordProbe } = registry();
    await expect(runtime.probe(TENANT, REFERENCE, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(requests).toEqual(['structured']);
    expect(recordProbe).not.toHaveBeenCalled();
  });

  it('reports no success when the record cannot be stored', async () => {
    vendor();
    const { runtime, recordProbe } = registry();
    recordProbe.mockRejectedValueOnce(new Error('synthetic store failure'));
    await expect(runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
      reason: 'invocation_failed',
    });
  });

  it('gives concurrent probes their own records', async () => {
    const requests = vendor();
    const { runtime, records } = registry();
    const receipts = await Promise.all([
      runtime.probe(TENANT, REFERENCE),
      runtime.probe(TENANT, REFERENCE),
    ]);
    expect(requests).toHaveLength(4);
    expect(records.map(({ input }) => input.id).sort()).toEqual(
      receipts.map((receipt) => receipt.receiptId).sort(),
    );
    expect(receipts[0].receiptId).not.toBe(receipts[1].receiptId);
  });

  it('counts uncached, cache read and creation tokens once across structured and stream updates', async () => {
    const requests = vendor((phase) =>
      phase === 'structured'
        ? Response.json(
            message([{ type: 'text', text: '{"verdict":"ok"}' }], 'end_turn', 3, {
              input_tokens: 2,
              cache_read_input_tokens: 5,
              cache_creation_input_tokens: 7,
            }),
          )
        : streamReply(
            {
              input_tokens: 10,
              cache_read_input_tokens: 4,
              cache_creation_input_tokens: 0,
            },
            [
              {
                stopReason: null,
                usage: {
                  output_tokens: 1,
                  input_tokens: 10,
                  cache_read_input_tokens: 4,
                  cache_creation_input_tokens: 6,
                },
              },
              {
                stopReason: null,
                usage: {
                  output_tokens: 2,
                  cache_creation_input_tokens: 6,
                },
              },
              {
                stopReason: 'end_turn',
                usage: {
                  output_tokens: 3,
                  cache_read_input_tokens: 4,
                },
              },
            ],
          ),
    );
    const { runtime, records } = registry();
    const receipt = await runtime.probe(TENANT, REFERENCE);

    expect(requests).toEqual(['structured', 'stream']);
    expect(receipt.usage).toEqual({ inputTokens: 34, outputTokens: 6 });
    expect(records).toEqual([
      {
        tenantId: TENANT,
        input: {
          ...REFERENCE,
          id: receipt.receiptId,
          checkedAt: receipt.checkedAt,
          outcome: 'passed',
          usage: { inputTokens: 34, outputTokens: 6 },
        },
      },
    ]);
  });

  it('counts explicit zero cache components without double counting', async () => {
    const requests = vendor((phase) =>
      phase === 'structured'
        ? Response.json(
            message([{ type: 'text', text: '{"verdict":"ok"}' }], 'end_turn', 3, {
              input_tokens: 2,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            }),
          )
        : streamReply(
            {
              input_tokens: 3,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
            [{ stopReason: 'end_turn', usage: { output_tokens: 3 } }],
          ),
    );
    const { runtime, records } = registry();
    const receipt = await runtime.probe(TENANT, REFERENCE);

    expect(requests).toEqual(['structured', 'stream']);
    expect(receipt.usage).toEqual({ inputTokens: 5, outputTokens: 6 });
    expect(records).toEqual([
      {
        tenantId: TENANT,
        input: {
          ...REFERENCE,
          id: receipt.receiptId,
          checkedAt: receipt.checkedAt,
          outcome: 'passed',
          usage: { inputTokens: 5, outputTokens: 6 },
        },
      },
    ]);
  });

  it('records a failed probe and refuses admission when a stream cache counter decreases', async () => {
    const requests = vendor((phase) =>
      phase === 'structured'
        ? Response.json(
            message([{ type: 'text', text: '{"verdict":"ok"}' }], 'end_turn', 3, {
              input_tokens: 2,
              cache_read_input_tokens: 5,
              cache_creation_input_tokens: 7,
            }),
          )
        : streamReply(
            {
              input_tokens: 10,
              cache_read_input_tokens: 4,
              cache_creation_input_tokens: 2,
            },
            [
              {
                stopReason: null,
                usage: { output_tokens: 1, cache_read_input_tokens: 5 },
              },
              {
                stopReason: 'end_turn',
                usage: { output_tokens: 3, cache_read_input_tokens: 4 },
              },
            ],
          ),
    );
    const { runtime, records } = registry();
    const plain = {
      promptCompatibility: 'plain-text/v1',
      messages: [{ role: 'user', content: 'synthetic' }],
    } as const;

    await expect(runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
      reason: 'invocation_failed',
    });
    expect(requests).toEqual(['structured', 'stream']);
    expect(records.map(({ input }) => [input.outcome, input.usage])).toEqual([['failed', null]]);
    await expect(runtime.invoke(TENANT, REFERENCE, plain)).rejects.toMatchObject({
      reason: 'unhealthy',
    });
    expect(requests).toEqual(['structured', 'stream']);
  });
});
