import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelRegistryStore, RegistryProbeInput, RegistrySelection } from '@ctr/db';
import { OpenAIProviderAdapter } from '@ctr/provider-runtime';
import { RegistryRuntime } from '../src/runtime.js';

const TENANT = '10000000-0000-4000-8000-000000000001';
const CONNECTION = '20000000-0000-4000-8000-000000000001';
const MODEL = '30000000-0000-4000-8000-000000000001';
const ALIAS = 'ctr-synthetic-openai-v1';
const KEY = 'synthetic-owned-openai-key';
const VAULT = 'vault://synthetic/openai-key';
const CONTRACT = { version: 'synthetic-openai-conformance/v1', sha256: `sha256:${'b'.repeat(64)}` };
const FINGERPRINT = `sha256:${createHash('sha256').update('ctr-independent-provider/v1:openai').digest('hex')}`;
const REFERENCE = { modelId: MODEL, modelVersion: 1 } as const;

afterEach(() => vi.unstubAllGlobals());

function approved(
  modelId = MODEL,
  modelAlias = ALIAS,
  modelVersion = 1,
  connectionId = CONNECTION,
): RegistrySelection {
  return {
    connection: {
      id: connectionId,
      version: 1,
      providerId: 'openai',
      endpointOrigin: 'https://api.openai.com',
      vaultReference: VAULT,
      providerFingerprint: FINGERPRINT,
      enabled: true,
      revoked: false,
    },
    model: {
      id: modelId,
      version: modelVersion,
      connectionId,
      connectionVersion: 1,
      modelAlias,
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
      connectionId,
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

function registry(initial = approved()) {
  let selection = initial;
  const records: Array<{ tenantId: string; input: RegistryProbeInput }> = [];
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
  const unused = async (): Promise<never> => {
    throw new Error('unexpected registry operation');
  };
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
  const runtime = new RegistryRuntime({
    store,
    timeoutMs: 30_000,
    providers: [
      {
        providerId: 'openai',
        endpointOrigin: 'https://api.openai.com',
        requiresCredential: true,
        activationContract: CONTRACT,
        modelProfile: (alias) =>
          alias === initial.model.modelAlias
            ? { profile: 'synthetic-fixed-text/v1', modelId: alias }
            : undefined,
        createAdapter: async (_connection, credential, _signal, context) => {
          if (credential !== KEY) throw new Error('synthetic credential unavailable');
          return new OpenAIProviderAdapter({
            apiKey: credential,
            model: ALIAS,
            authorize: context.authorize,
          });
        },
      },
    ],
    resolveCredential: async (reference) => {
      if (reference !== VAULT) throw new Error('unexpected credential reference');
      return KEY;
    },
  });
  return {
    runtime,
    records,
    recordProbe,
    readSelection: () => structuredClone(selection),
    revoke: () => {
      selection = {
        ...selection,
        activationReview: { ...selection.activationReview!, revokedAt: new Date().toISOString() },
      };
    },
  };
}

const part = (text: string) => ({ type: 'output_text', text, annotations: [] });
const item = (text: string, status = 'completed') => ({
  id: 'msg_owned',
  type: 'message',
  role: 'assistant',
  status,
  content: [part(text)],
});
function message(text = 'ok', extra: Record<string, unknown> = {}) {
  return {
    id: 'resp_owned',
    object: 'response',
    model: ALIAS,
    status: 'completed',
    error: null,
    incomplete_details: null,
    output: [item(text)],
    usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
    ...extra,
  };
}
function stream(
  text = 'ok',
  model = ALIAS,
  usage: Record<string, unknown> = {
    input_tokens: 2,
    output_tokens: 3,
    total_tokens: 5,
  },
) {
  const initial = message('', { model, status: 'in_progress', output: [], usage: null });
  const index = { item_id: 'msg_owned', output_index: 0, content_index: 0 };
  const events = [
    { type: 'response.created', response: initial },
    { type: 'response.in_progress', response: initial },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item('', 'in_progress'), content: [] },
    },
    { type: 'response.content_part.added', ...index, part: part('') },
    { type: 'response.output_text.delta', ...index, delta: text },
    { type: 'response.output_text.done', ...index, text },
    { type: 'response.content_part.done', ...index, part: part(text) },
    { type: 'response.output_item.done', output_index: 0, item: item(text) },
    { type: 'response.completed', response: message(text, { model, usage }) },
  ];
  return events
    .map(
      (event, sequence_number) =>
        `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`,
    )
    .join('');
}
type Phase = 'structured' | 'stream' | 'plain';
function vendor(
  respond: (phase: Phase, model: string, signal: AbortSignal) => Response | Promise<Response> = (
    phase,
    model,
  ) =>
    phase === 'stream'
      ? new Response(stream('ok', model), { headers: { 'content-type': 'text/event-stream' } })
      : Response.json(message(phase === 'structured' ? '{"verdict":"ok"}' : 'ok', { model })),
) {
  const requests = [] as unknown as Phase[] & { models: string[] };
  Object.defineProperty(requests, 'models', { value: [], enumerable: false });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(init.redirect).toBe('error');
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(String(init.body)) as {
      model: string;
      stream?: boolean;
      text?: { format?: { type?: string } };
    };
    const phase: Phase = body.stream
      ? 'stream'
      : body.text?.format?.type === 'json_schema'
        ? 'structured'
        : 'plain';
    requests.push(phase);
    requests.models.push(body.model);
    return respond(phase, body.model, init.signal as AbortSignal);
  });
  return requests;
}

describe('OpenAI registry conformance and capability record', () => {
  it('records only after structured invocation and complete streaming, then admits through stored health', async () => {
    const requests = vendor((phase) =>
      phase === 'structured'
        ? Response.json(
            message('{"verdict":"ok"}', {
              usage: { input_tokens: 7, output_tokens: 11, total_tokens: 18 },
            }),
          )
        : phase === 'stream'
          ? new Response(
              stream('ok', ALIAS, { input_tokens: 13, output_tokens: 17, total_tokens: 30 }),
              { headers: { 'content-type': 'text/event-stream' } },
            )
          : Response.json(message('ok')),
    );
    const state = registry();
    await expect(
      state.runtime.invoke(TENANT, REFERENCE, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic' }],
      }),
    ).rejects.toMatchObject({ reason: 'unhealthy' });
    expect(requests).toEqual([]);
    const receipt = await state.runtime.probe(TENANT, REFERENCE);
    expect(receipt).toMatchObject({
      profile: 'ctr-provider-text-json/v1',
      evidence: 'adapter-invocation',
      provider: 'openai',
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
    expect(state.records).toEqual([
      {
        tenantId: TENANT,
        input: {
          ...REFERENCE,
          id: receipt.receiptId,
          checkedAt: receipt.checkedAt,
          outcome: 'passed',
          usage: { inputTokens: 20, outputTokens: 28 },
        },
      },
    ]);
    await expect(
      state.runtime.invoke(TENANT, REFERENCE, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic' }],
      }),
    ).resolves.toMatchObject({ text: 'ok' });
    expect(requests).toEqual(['structured', 'stream', 'plain']);
  });

  it.each([
    ['inconsistent total', { input_tokens: 13, output_tokens: 17, total_tokens: 31 }],
    ['negative count', { input_tokens: -13, output_tokens: 17, total_tokens: 4 }],
    ['missing required counter', { input_tokens: 13, total_tokens: 13 }],
  ])(
    'records one sanitized failed receipt for terminal stream usage with %s',
    async (_label, usage) => {
      const state = registry();
      const requests = vendor((phase, model) =>
        phase === 'stream'
          ? new Response(stream('ok', model, usage), {
              headers: { 'content-type': 'text/event-stream' },
            })
          : Response.json(message('{"verdict":"ok"}')),
      );

      const failure = await state.runtime.probe(TENANT, REFERENCE).catch((error: unknown) => error);
      expect(failure).toMatchObject({ reason: 'invocation_failed' });
      expect(JSON.stringify(failure)).not.toContain('total_tokens');
      expect(JSON.stringify(failure)).not.toContain('synthetic-owned-openai-key');
      expect(requests).toEqual(['structured', 'stream']);
      expect(state.records).toHaveLength(1);
      expect(state.records[0]).toMatchObject({
        tenantId: TENANT,
        input: { ...REFERENCE, outcome: 'failed', usage: null },
      });
      expect(state.readSelection().model.health.status).toBe('unhealthy');

      await expect(
        state.runtime.invoke(TENANT, REFERENCE, {
          promptCompatibility: 'plain-text/v1',
          messages: [{ role: 'user', content: 'synthetic' }],
        }),
      ).rejects.toMatchObject({ reason: 'unhealthy' });
      expect(requests).toEqual(['structured', 'stream']);
      expect(state.records).toHaveLength(1);
    },
  );

  it('does not start streaming when the structured operation fails', async () => {
    const state = registry();
    const requests = vendor((phase) => {
      if (phase === 'structured') throw new Error('private synthetic operation detail');
      return new Response(stream(), { headers: { 'content-type': 'text/event-stream' } });
    });

    const failure = await state.runtime.probe(TENANT, REFERENCE).catch((error: unknown) => error);
    expect(failure).toMatchObject({ reason: 'invocation_failed' });
    expect(JSON.stringify(failure)).not.toContain('private synthetic operation detail');
    expect(requests).toEqual(['structured']);
    expect(state.records).toHaveLength(1);
    expect(state.records[0]).toMatchObject({
      tenantId: TENANT,
      input: { ...REFERENCE, outcome: 'failed', usage: null },
    });
    expect(state.readSelection().model.health.status).toBe('unhealthy');

    await expect(
      state.runtime.invoke(TENANT, REFERENCE, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic' }],
      }),
    ).rejects.toMatchObject({ reason: 'unhealthy' });
    expect(requests).toEqual(['structured']);
    expect(state.records).toHaveLength(1);
  });

  it('sends no follow-up request after revocation between probe operations', async () => {
    const state = registry();
    const requests = vendor(() => {
      state.revoke();
      return Response.json(message('{"verdict":"ok"}'));
    });
    await expect(state.runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
      reason: 'invocation_failed',
    });
    expect(requests).toEqual(['structured']);
    expect(state.records.map(({ input }) => input.outcome)).toEqual(['failed']);
  });

  it('does not record success for an incomplete stream or mismatched response model', async () => {
    const incomplete = registry();
    const requests = vendor((phase) =>
      phase === 'stream'
        ? new Response('event: response.created\ndata: {}\n\n', {
            headers: { 'content-type': 'text/event-stream' },
          })
        : Response.json(message('{"verdict":"ok"}')),
    );
    await expect(incomplete.runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
      reason: 'invocation_failed',
    });
    expect(requests).toEqual(['structured', 'stream']);
    expect(incomplete.records.map(({ input }) => input.outcome)).toEqual(['failed']);

    const mismatched = registry();
    const mismatchRequests = vendor((phase) =>
      phase === 'structured'
        ? Response.json(message('{"verdict":"ok"}', { model: 'other-model' }))
        : Response.json(message()),
    );
    await expect(mismatched.runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
      reason: 'invocation_failed',
    });
    expect(mismatchRequests).toEqual(['structured']);
    expect(mismatched.records.map(({ input }) => input.outcome)).toEqual(['failed']);
  });

  it('does not return success when capability persistence is refused', async () => {
    vendor();
    const state = registry();
    state.recordProbe.mockRejectedValueOnce(new Error('synthetic persistence refusal'));
    await expect(state.runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
      reason: 'invocation_failed',
    });
    expect(state.recordProbe).toHaveBeenCalledOnce();
  });

  it('isolates a cancelled in-flight stream from an overlapping completed revision', async () => {
    const cancelledSelection = approved(
      '30000000-0000-4000-8000-000000000011',
      ALIAS,
      7,
      '20000000-0000-4000-8000-000000000011',
    );
    const completedSelection = approved(
      '30000000-0000-4000-8000-000000000012',
      ALIAS,
      3,
      '20000000-0000-4000-8000-000000000012',
    );
    const cancelled = registry(cancelledSelection);
    const completed = registry(completedSelection);
    const cancelController = new AbortController();

    let streamStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      streamStarted = resolve;
    });
    let resolveLate!: () => void;
    let settleCancellation!: () => void;
    const cancellationSettled = new Promise<void>((resolve) => {
      settleCancellation = resolve;
    });
    let settleLate!: () => void;
    const lateSettled = new Promise<void>((resolve) => {
      settleLate = resolve;
    });
    let pulls = 0;
    const blockedBody = () => {
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (pulls++ === 0) {
              controller.enqueue(new TextEncoder().encode('event: response.created\ndata: '));
              streamStarted();
              return;
            }
            return new Promise<void>((resolve) => {
              resolveLate = () => {
                try {
                  controller.enqueue(
                    new TextEncoder().encode(
                      stream('late private payload', cancelledSelection.model.modelAlias),
                    ),
                  );
                } catch {
                  // A cancelled consumer may already have closed the stream.
                }
                settleLate();
                resolve();
              };
            });
          },
          cancel() {
            settleCancellation();
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    };

    let streams = 0;
    const requests = vendor((phase, model) =>
      phase === 'stream' && streams++ === 0
        ? blockedBody()
        : phase === 'stream'
          ? new Response(stream('ok', model), { headers: { 'content-type': 'text/event-stream' } })
          : Response.json(message(phase === 'structured' ? '{"verdict":"ok"}' : 'ok', { model })),
    );

    const cancelledProbe = cancelled.runtime.probeWithCompletion(
      TENANT,
      { modelId: cancelledSelection.model.id, modelVersion: cancelledSelection.model.version },
      cancelController.signal,
    );
    await started;
    const completedReceipt = await completed.runtime.probe(TENANT, {
      modelId: completedSelection.model.id,
      modelVersion: completedSelection.model.version,
    });
    cancelController.abort();

    const cancellationError = await cancelledProbe.result.catch((error: unknown) => error);
    expect(cancellationError).toMatchObject({ reason: 'cancelled' });
    await cancelledProbe.completion;
    await cancellationSettled;
    resolveLate();
    await lateSettled;

    expect(requests).toEqual(['structured', 'stream', 'structured', 'stream']);
    expect(requests.models).toEqual([
      cancelledSelection.model.modelAlias,
      cancelledSelection.model.modelAlias,
      completedSelection.model.modelAlias,
      completedSelection.model.modelAlias,
    ]);
    expect(cancelled.records).toEqual([]);
    expect(cancelled.readSelection().model.health.status).toBe('unknown');
    expect(completed.records).toEqual([
      {
        tenantId: TENANT,
        input: {
          modelId: completedSelection.model.id,
          modelVersion: completedSelection.model.version,
          id: completedReceipt.receiptId,
          checkedAt: completedReceipt.checkedAt,
          outcome: 'passed',
          usage: { inputTokens: 4, outputTokens: 6 },
        },
      },
    ]);
    expect(completed.readSelection().model.health).toMatchObject({ status: 'healthy' });
    const diagnostic = JSON.stringify(cancellationError);
    expect(diagnostic.length).toBeLessThan(1_000);
    expect(diagnostic).not.toContain('late private payload');
    expect(JSON.stringify([cancelled.records, completed.records])).not.toContain(
      'late private payload',
    );
    expect(JSON.stringify([cancelled.records, completed.records]).length).toBeLessThan(1_000);
  });
});
