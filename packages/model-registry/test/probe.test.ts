import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkProviderRequest,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderStreamRequest,
} from '@ctr/core';
import {
  createModelRegistryStore,
  openTenantDatabase,
  type ModelRegistryStore,
  type RegistryConnectionRecord,
  type RegistryHealthInput,
  type RegistryModelReference,
  type RegistryProbeInput,
  type RegistrySelection,
  type TrackTransactionCompletion,
} from '@ctr/db';
import { AnthropicProviderAdapter, OpenAIProviderAdapter } from '@ctr/provider-runtime';
import { MockProviderAdapter } from '@ctr/review';
import { simulateTenantPool } from '../../db/test/support/simulated-tenant-pool.mjs';
import { createProbeSchedule } from '../src/probe-schedule.js';
import {
  RegistryRuntime,
  RegistryRuntimeError,
  type ApprovedRegistryProvider,
  type RegistryProviderCallContext,
} from '../src/runtime.js';

// Managed approvals and transport counters below are synthetic. No vendor request,
// external vault or real terms approval is represented by this author test.
const TENANT = '10000000-0000-4000-8000-000000000001';
const CONNECTION = '20000000-0000-4000-8000-000000000001';
const MODEL = '30000000-0000-4000-8000-000000000001';
const REFERENCE = { modelId: MODEL, modelVersion: 3 } as const;
const SECRET = 'synthetic-probe-secret-canary';
const CONTRACT = {
  version: 'synthetic-probe-test/v1',
  sha256: `sha256:${'c'.repeat(64)}`,
} as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function selection(provider: RegistryConnectionRecord['providerId'] = 'mock'): RegistrySelection {
  const fingerprint = `sha256:${createHash('sha256').update(`ctr-independent-provider/v1:${provider}`).digest('hex')}`;
  return {
    connection: {
      id: CONNECTION,
      version: 2,
      providerId: provider,
      endpointOrigin: provider === 'mock' ? 'mock://local' : `https://api.${provider}.com`,
      vaultReference: 'vault://synthetic/probe-key',
      providerFingerprint: fingerprint,
      enabled: true,
      revoked: false,
    },
    model: {
      id: MODEL,
      version: 3,
      connectionId: CONNECTION,
      connectionVersion: 2,
      modelAlias: 'registered-probe-model',
      capabilities: { streaming: true, structuredOutput: true },
      contextWindow: 2048,
      maxOutputTokens: 64,
      promptCompatibility: 'plain-text/v1',
      enabled: true,
      health: { status: 'unknown', checkedAt: null, validUntil: null },
    },
    activationReview:
      provider === 'mock'
        ? null
        : {
            id: '40000000-0000-4000-8000-000000000001',
            tenantId: TENANT,
            connectionId: CONNECTION,
            connectionVersion: 2,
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

function harness(initial = selection(), timeoutMs = 5000) {
  let current: RegistrySelection | undefined = initial;
  let context: RegistryProviderCallContext;
  let beforeRequest: () => void | Promise<void> = () => {};
  let streamFinished = false;
  const transport: ('invoke' | 'stream')[] = [];
  const healthObservations: { status: string; completed: boolean; requests: number }[] = [];
  const unused = async (): Promise<never> => {
    throw new Error('Unexpected admin operation');
  };
  const getSelection = vi.fn(
    async (
      _tenant: string,
      _reference: RegistryModelReference,
      _signal?: AbortSignal,
      _trackCompletion?: TrackTransactionCompletion,
    ) => structuredClone(current),
  );
  const recordHealth = vi.fn(
    async (_tenant: string, input: RegistryHealthInput, _signal?: AbortSignal) => {
      healthObservations.push({
        status: input.status,
        completed: streamFinished,
        requests: transport.length,
      });
      if (current)
        current = {
          ...current,
          model: {
            ...current.model,
            health: {
              status: input.status,
              checkedAt: input.checkedAt,
              validUntil: input.validUntil,
            },
          },
        };
    },
  );
  const recordProbe = vi.fn(
    async (
      tenant: string,
      input: RegistryProbeInput,
      signal?: AbortSignal,
      _trackCompletion?: TrackTransactionCompletion,
    ) => {
      await recordHealth(
        tenant,
        {
          modelId: input.modelId,
          modelVersion: input.modelVersion,
          status: input.outcome === 'passed' ? 'healthy' : 'unhealthy',
          checkedAt: input.checkedAt,
          validUntil: new Date(Date.parse(input.checkedAt) + 300_000).toISOString(),
        },
        signal,
      );
    },
  );
  const store: ModelRegistryStore = {
    getSelection,
    recordHealth,
    recordProbe,
    listProbes: unused,
    registerConnection: unused,
    registerModel: unused,
    setConnectionEnabled: unused,
    revokeConnection: unused,
    setModelEnabled: unused,
  };
  const respond = vi.fn((request: ProviderRequest<unknown>) => ({
    outcome: 'success' as const,
    text: request.structuredOutput === undefined ? 'ok' : '{"verdict":"ok"}',
    usage: { inputTokens: 3, outputTokens: 2 },
  }));
  const delegate = new MockProviderAdapter({ provider: initial.connection.providerId, respond });
  const delegatedInvoke = vi.spyOn(delegate, 'invoke');
  const delegatedStream = vi.spyOn(delegate, 'stream');
  const adapter: ProviderAdapter = {
    provider: delegate.provider,
    capabilities: delegate.capabilities,
    async invoke<T = never>(
      request: ProviderRequest<T>,
      options?: ProviderCallOptions,
    ): Promise<ProviderResponse<T>> {
      // Invalid/cancelled requests are still exercised against the actual adapter,
      // while the synthetic transport counter represents only admitted requests.
      if (options?.signal?.aborted) return delegate.invoke(request, options);
      try {
        checkProviderRequest(delegate.provider, delegate.capabilities, request, 'invoke');
      } catch {
        return delegate.invoke(request, options);
      }
      await beforeRequest();
      await context.authorize(options?.signal ?? new AbortController().signal);
      transport.push('invoke');
      return delegate.invoke(request, options);
    },
    async *stream(request: ProviderStreamRequest, options?: ProviderCallOptions) {
      await beforeRequest();
      await context.authorize(options?.signal ?? new AbortController().signal);
      transport.push('stream');
      yield* delegate.stream(request, options);
      streamFinished = true;
    },
  };
  const invoke = vi.spyOn(adapter, 'invoke');
  const stream = vi.spyOn(adapter, 'stream');
  const resolveCredential = vi.fn(async (_reference: string, _signal: AbortSignal) => SECRET);
  const createAdapter = vi.fn(
    async (
      _connection: RegistryConnectionRecord,
      _credential: string | undefined,
      _signal: AbortSignal,
      callContext: RegistryProviderCallContext,
    ) => {
      context = callContext;
      return adapter;
    },
  );
  const binding: ApprovedRegistryProvider = {
    providerId: initial.connection.providerId,
    endpointOrigin: initial.connection.endpointOrigin,
    requiresCredential: true,
    // Exact synthetic alias policy only; never evidence of a qualified vendor model.
    ...(initial.connection.providerId === 'mock'
      ? {}
      : {
          modelProfile: (alias: string) =>
            alias === initial.model.modelAlias
              ? Object.freeze({ profile: 'synthetic-fixture-model/v1', modelId: alias })
              : undefined,
        }),
    ...(initial.connection.providerId === 'mock' ? {} : { activationContract: CONTRACT }),
    createAdapter,
  };
  const runtime = new RegistryRuntime({
    store,
    providers: [binding],
    resolveCredential,
    timeoutMs,
  });
  return {
    runtime,
    store,
    getSelection,
    recordHealth,
    recordProbe,
    healthObservations,
    respond,
    delegate,
    delegatedInvoke,
    delegatedStream,
    adapter,
    invoke,
    stream,
    resolveCredential,
    createAdapter,
    transport,
    setSelection: (next: RegistrySelection | undefined) => {
      current = next;
    },
    setBeforeRequest: (hook: () => void | Promise<void>) => {
      beforeRequest = hook;
    },
  };
}

describe('scheduled runtime probes', () => {
  function scheduleFor(runtime: RegistryRuntime, onFailure?: (error: unknown) => void) {
    return createProbeSchedule({
      targets: [{ tenantId: TENANT, reference: REFERENCE }],
      intervalMs: 20,
      probe: async (tenantId, reference, signal) => {
        const { result, completion } = runtime.probeWithCompletion(tenantId, reference, signal);
        try {
          await result;
        } catch (error) {
          onFailure?.(error);
          throw error;
        } finally {
          await completion;
        }
      },
    });
  }

  it.each(['timeout', 'cancelled'])('drains a queued checkout after %s', async (reason) => {
    vi.useFakeTimers();
    const pool = simulateTenantPool();
    const db = openTenantDatabase({
      connectionString: 'postgresql:///probe_fixture',
      maxConnections: 1,
    });
    const occupied = deferred<void>();
    const release = deferred<void>();
    const hold = db.transaction(TENANT, async () => {
      occupied.resolve();
      await release.promise;
    });
    const runtime = new RegistryRuntime({
      store: createModelRegistryStore(db),
      providers: [],
      resolveCredential: vi.fn(),
      timeoutMs: 100,
    });
    const failure = vi.fn();
    const schedule = scheduleFor(runtime, failure);
    try {
      await occupied.promise;
      const queriesBeforeProbe = pool.queryCount();
      schedule.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(pool.waitingCount()).toBe(1);

      const stopped = vi.fn();
      const stopping = reason === 'cancelled' ? schedule.stop().then(stopped) : undefined;
      await vi.advanceTimersByTimeAsync(reason === 'timeout' ? 120 : 0);
      expect(failure).toHaveBeenCalledWith(expect.objectContaining({ reason }));
      expect(pool.waitingCount()).toBe(1);
      expect(pool.checkoutCount()).toBe(2);
      expect(stopped).not.toHaveBeenCalled();

      release.resolve();
      await hold;
      await vi.advanceTimersByTimeAsync(0);
      expect(pool.waitingCount()).toBe(0);
      // The holding transaction commits and resets. The canceled checkout runs no SQL.
      expect(pool.queryCount()).toBe(queriesBeforeProbe + 2);
      if (stopping) {
        await stopping;
        expect(stopped).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(20);
        expect(pool.checkoutCount()).toBe(2);
      } else {
        await vi.advanceTimersByTimeAsync(19);
        expect(pool.checkoutCount()).toBe(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(pool.checkoutCount()).toBe(3);
      }
    } finally {
      release.resolve();
      await hold;
      await schedule.stop();
      await db.close();
    }
  });

  function setup() {
    const h = harness(selection(), 100);
    const cleanup = deferred<void>();
    h.getSelection.mockImplementation(async (_tenant, _reference, signal) => {
      await new Promise<void>((resolve) =>
        signal!.addEventListener('abort', () => resolve(), { once: true }),
      );
      await cleanup.promise;
      return undefined;
    });
    return { ...h, cleanup, schedule: scheduleFor(h.runtime) };
  }

  it('waits for runtime cleanup on stop', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.schedule.start();
    await vi.advanceTimersByTimeAsync(0);
    let stopped = false;
    const stopping = h.schedule.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    expect(h.getSelection).toHaveBeenCalledTimes(1);
    h.cleanup.resolve();
    await stopping;
    expect(stopped).toBe(true);
  });

  it('waits for timed-out runtime cleanup before starting another cycle', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.schedule.start();
    await vi.advanceTimersByTimeAsync(200);
    expect(h.getSelection).toHaveBeenCalledTimes(1);
    h.cleanup.resolve();
    await vi.advanceTimersByTimeAsync(19);
    expect(h.getSelection).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.getSelection).toHaveBeenCalledTimes(2);
    await h.schedule.stop();
  });

  it('observes early cleanup errors and sanitizes them after all store work settles', async () => {
    const h = harness();
    const slow = deferred<void>();
    const selectionReady = deferred<void>();
    h.getSelection.mockImplementationOnce(async (_tenant, _ref, _signal, track) => {
      track!(Promise.reject(new Error(SECRET)));
      track!(slow.promise);
      await selectionReady.promise;
      return selection();
    });
    const { result, completion } = h.runtime.probeWithCompletion(TENANT, REFERENCE);
    const failure = vi.fn();
    const observed = completion.catch(failure);
    await new Promise<void>((resolve) => setImmediate(resolve));
    selectionReady.resolve();
    await result;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(failure).not.toHaveBeenCalled();
    slow.resolve();
    await observed;
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'unavailable',
        message: 'Registry invocation unavailable',
      }),
    );
  });

  it('holds connection-test capacity through receipt cleanup without changing routing', async () => {
    const h = harness();
    const cleanup = deferred<void>();
    const recorded = deferred<void>();
    h.recordProbe.mockImplementationOnce(async (_tenant, _input, _signal, track) => {
      track?.(cleanup.promise);
      recorded.resolve();
    });
    const settled = vi.fn();
    const result = h.runtime.probeForConnectionTest(TENANT, REFERENCE).finally(settled);
    await recorded.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).not.toHaveBeenCalled();
    cleanup.resolve();
    await result;
    expect(settled).toHaveBeenCalledOnce();
    for (const [, options] of [...h.invoke.mock.calls, ...h.stream.mock.calls])
      expect(options?.trackCompletion).toBeUndefined();
  });

  it('keeps operator dispatch untracked and handles rejected store cleanup', async () => {
    const h = harness();
    h.recordProbe.mockImplementationOnce(async (_tenant, _input, _signal, track) => {
      track!(Promise.reject(new Error(SECRET)));
    });
    await h.runtime.probe(TENANT, REFERENCE);
    await new Promise<void>((resolve) => setImmediate(resolve));
    for (const [, options] of [...h.invoke.mock.calls, ...h.stream.mock.calls])
      expect(options?.trackCompletion).toBeUndefined();
  });

  it('keeps ordinary probe results bounded while completion waits for cleanup', async () => {
    vi.useFakeTimers();
    const h = setup();
    const { result, completion } = h.runtime.probeWithCompletion(TENANT, REFERENCE);
    const outcome = expect(result).rejects.toMatchObject({ reason: 'timeout' });
    let completed = false;
    void completion.then(() => {
      completed = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    await outcome;
    expect(completed).toBe(false);
    h.cleanup.resolve();
    await completion;
    expect(completed).toBe(true);
  });

  it.each(['dispatch', 'passed receipt', 'failed receipt'])(
    'drains store cleanup after cancellation during %s',
    async (phase) => {
      vi.useFakeTimers();
      const h = harness(selection(), 100);
      const cleanup = deferred<void>();
      const entered = vi.fn();
      const interrupt = async (
        signal?: AbortSignal,
        trackCompletion?: TrackTransactionCompletion,
      ) => {
        trackCompletion?.(cleanup.promise);
        entered();
        await new Promise<void>((resolve) =>
          signal!.addEventListener('abort', () => resolve(), { once: true }),
        );
        throw new Error('store cancelled');
      };
      if (phase === 'dispatch') {
        h.setBeforeRequest(() => {
          h.getSelection.mockImplementationOnce((_tenant, _ref, ...options) =>
            interrupt(...options),
          );
        });
      } else {
        if (phase === 'failed receipt')
          h.setBeforeRequest(() => {
            throw new Error('probe failed');
          });
        h.recordProbe.mockImplementationOnce((_tenant, _input, ...options) =>
          interrupt(...options),
        );
      }

      const { result, completion } = h.runtime.probeWithCompletion(TENANT, REFERENCE);
      const rejection = expect(result).rejects.toMatchObject({ reason: 'timeout' });
      const completed = vi.fn();
      void completion.then(completed);
      await vi.advanceTimersByTimeAsync(0);
      expect(entered).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(100);
      await rejection;
      expect(completed).not.toHaveBeenCalled();
      cleanup.resolve();
      await completion;
      expect(completed).toHaveBeenCalledOnce();
    },
  );

  it.each(['next', 'return'] as const)(
    'waits for a pending iterator %s before the next cycle',
    async (last) => {
      vi.useFakeTimers();
      const h = harness(selection(), 100);
      const cleanup = { next: deferred<void>(), return: deferred<void>() };
      const done = { done: true, value: undefined } as const;
      const close = vi.fn(async () => {
        await cleanup.return.promise;
        return done;
      });
      h.stream.mockImplementation((_request, options) => ({
        [Symbol.asyncIterator]: () => ({
          async next() {
            await new Promise<void>((resolve) =>
              options!.signal!.addEventListener('abort', () => resolve(), { once: true }),
            );
            await cleanup.next.promise;
            return done;
          },
          return: close,
        }),
      }));
      const schedule = scheduleFor(h.runtime);
      schedule.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(close).toHaveBeenCalledTimes(1);
      cleanup[last === 'next' ? 'return' : 'next'].resolve();
      await vi.advanceTimersByTimeAsync(100);
      expect(h.stream).toHaveBeenCalledTimes(1);
      cleanup[last].resolve();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(19);
      expect(h.stream).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.stream).toHaveBeenCalledTimes(2);
      await schedule.stop();
      expect(h.recordProbe).not.toHaveBeenCalled();
    },
  );

  it.each(['anthropic', 'openai'] as const)(
    'waits for %s fetch and its late response body to close on stop',
    async (provider) => {
      vi.useFakeTimers();
      const initial = selection(provider);
      const model = provider === 'anthropic' ? 'claude-sonnet-4-6' : initial.model.modelAlias;
      const h = harness({ ...initial, model: { ...initial.model, modelAlias: model } }, 100);
      h.createAdapter.mockImplementation(async (_connection, _credential, _signal, context) => {
        const options = { apiKey: SECRET, authorize: context.authorize };
        return provider === 'anthropic'
          ? new AnthropicProviderAdapter(options)
          : new OpenAIProviderAdapter({ ...options, model });
      });
      const fetchCleanup = deferred<void>();
      const bodyCleanup = deferred<void>();
      const cancelBody = vi.fn(() => bodyCleanup.promise);
      const aborted = vi.fn();
      const fetchStub = vi.fn<typeof fetch>(async (_url, options) => {
        options!.signal!.addEventListener('abort', aborted, { once: true });
        await fetchCleanup.promise;
        return new Response(new ReadableStream({ cancel: cancelBody }));
      });
      vi.stubGlobal('fetch', fetchStub);

      const schedule = scheduleFor(h.runtime);
      schedule.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchStub).toHaveBeenCalledTimes(1);
      const stopped = vi.fn();
      const stopping = schedule.stop().then(stopped);
      await vi.advanceTimersByTimeAsync(0);
      expect(aborted).toHaveBeenCalledTimes(1);
      expect(stopped).not.toHaveBeenCalled();

      fetchCleanup.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(cancelBody).toHaveBeenCalledTimes(1);
      expect(stopped).not.toHaveBeenCalled();
      bodyCleanup.resolve();
      await stopping;
      expect(stopped).toHaveBeenCalledTimes(1);
      expect(h.recordProbe).not.toHaveBeenCalled();
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('registry capability probe and health receipt', () => {
  it('reloads a revoked managed review before resolving credentials for a probe', async () => {
    const first = selection('anthropic');
    const h = harness(first);
    h.getSelection.mockImplementationOnce(async () => {
      h.setSelection({
        ...first,
        activationReview: { ...first.activationReview!, decision: 'rejected' },
      });
      return first;
    });
    await expect(h.runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
      reason: 'terms_not_current',
    });
    expect(h.getSelection).toHaveBeenCalledTimes(2);
    expect(h.resolveCredential).not.toHaveBeenCalled();
    expect(h.createAdapter).not.toHaveBeenCalled();
    expect(h.transport).toEqual([]);
  });

  it('bootstraps unknown health only after the actual full adapter profile succeeds', async () => {
    const h = harness();
    await expect(
      h.runtime.invoke(TENANT, REFERENCE, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic' }],
      }),
    ).rejects.toMatchObject({ reason: 'unhealthy' });
    expect(h.resolveCredential).not.toHaveBeenCalled();
    const receipt = await h.runtime.probe(TENANT, REFERENCE);
    expect(receipt).toMatchObject({
      profile: 'ctr-provider-text-json/v1',
      evidence: 'adapter-invocation',
      provider: 'mock',
      model: 'registered-probe-model',
      checks: [
        'invalid_request_rejection',
        'pre_cancel_rejection',
        'structured_invoke',
        'stream_completion',
      ],
      unsupported: ['tool_calls'],
      notExercised: ['live_error_conditions', 'cache_hit', 'terms_eligibility', 'retention'],
      usage: { inputTokens: 6, outputTokens: 4 },
    });
    expect(h.recordProbe).toHaveBeenCalledWith(
      TENANT,
      {
        ...REFERENCE,
        id: receipt.receiptId,
        outcome: 'passed',
        checkedAt: receipt.checkedAt,
        usage: { inputTokens: 6, outputTokens: 4 },
      },
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(h.delegatedInvoke).toHaveBeenCalledTimes(3);
    expect(h.delegatedStream).toHaveBeenCalledTimes(1);
    expect(h.respond).toHaveBeenCalledTimes(2);
    expect(h.transport).toEqual(['invoke', 'stream']);
    expect(h.healthObservations).toEqual([{ status: 'healthy', completed: true, requests: 2 }]);
    expect(h.recordHealth).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ ...REFERENCE, status: 'healthy' }),
      expect.any(AbortSignal),
    );
    const health = h.recordHealth.mock.calls[0]![1];
    expect(Date.parse(health.validUntil) - Date.parse(health.checkedAt)).toBe(300_000);
    await expect(
      h.runtime.invoke(TENANT, REFERENCE, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic' }],
      }),
    ).resolves.toMatchObject({ text: 'ok' });
  });

  it('can re-probe stale health instead of requiring an already passing model', async () => {
    const s = selection();
    const h = harness({
      ...s,
      model: {
        ...s.model,
        health: {
          status: 'healthy',
          checkedAt: new Date(Date.now() - 600_000).toISOString(),
          validUntil: new Date(Date.now() - 300_000).toISOString(),
        },
      },
    });
    await expect(h.runtime.probe(TENANT, REFERENCE)).resolves.toMatchObject({
      evidence: 'adapter-invocation',
    });
    expect(h.recordHealth).toHaveBeenCalledTimes(1);
    expect(h.recordHealth.mock.calls[0]![1].status).toBe('healthy');
  });

  const admissionFailures: [
    string,
    (s: RegistrySelection) => RegistrySelection | undefined,
    string,
  ][] = [
    ['missing version', () => undefined, 'unavailable'],
    [
      'wrong model revision',
      (s) => ({ ...s, model: { ...s.model, version: 4 } }),
      'identity_mismatch',
    ],
    [
      'wrong connection revision',
      (s) => ({ ...s, model: { ...s.model, connectionVersion: 1 } }),
      'identity_mismatch',
    ],
    ['disabled model', (s) => ({ ...s, model: { ...s.model, enabled: false } }), 'disabled'],
    [
      'disabled connection',
      (s) => ({ ...s, connection: { ...s.connection, enabled: false } }),
      'disabled',
    ],
    [
      'revoked connection',
      (s) => ({ ...s, connection: { ...s.connection, revoked: true } }),
      'revoked',
    ],
    [
      'undeclared streaming',
      (s) => ({
        ...s,
        model: { ...s.model, capabilities: { ...s.model.capabilities, streaming: false } },
      }),
      'unsupported',
    ],
    [
      'undeclared structured output',
      (s) => ({
        ...s,
        model: { ...s.model, capabilities: { ...s.model.capabilities, structuredOutput: false } },
      }),
      'unsupported',
    ],
    [
      'insufficient probe output budget',
      (s) => ({ ...s, model: { ...s.model, maxOutputTokens: 63 } }),
      'unsupported',
    ],
  ];
  it.each(admissionFailures)(
    'rejects %s before any credential, adapter or health work',
    async (_name, change, reason) => {
      const h = harness();
      h.setSelection(change(selection()));
      await expect(h.runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({ reason });
      expect(h.resolveCredential).not.toHaveBeenCalled();
      expect(h.createAdapter).not.toHaveBeenCalled();
      expect(h.respond).not.toHaveBeenCalled();
      expect(h.recordHealth).not.toHaveBeenCalled();
      expect(h.recordProbe).not.toHaveBeenCalled();
    },
  );

  it('admits an explicitly synthetic managed review and rechecks it before each of the two profile requests', async () => {
    const h = harness(selection('anthropic'));
    await expect(h.runtime.probe(TENANT, REFERENCE)).resolves.toMatchObject({
      provider: 'anthropic',
    });
    expect(h.getSelection).toHaveBeenCalledTimes(5);
    expect(h.transport).toEqual(['invoke', 'stream']);
    expect(h.recordHealth.mock.calls[0]![1].status).toBe('healthy');
  });

  it.each(['missing', 'rejected', 'revoked', 'different-contract'] as const)(
    'denies a managed probe with %s terms before secret or adapter work',
    async (state) => {
      const s = selection('anthropic');
      const review = s.activationReview!;
      const h = harness({
        ...s,
        activationReview:
          state === 'missing'
            ? null
            : {
                ...review,
                ...(state === 'rejected' ? { decision: 'rejected' as const } : {}),
                ...(state === 'revoked' ? { revokedAt: new Date().toISOString() } : {}),
                ...(state === 'different-contract'
                  ? { contractVersion: 'different-synthetic-contract/v1' }
                  : {}),
              },
      });
      await expect(h.runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
        reason: 'terms_not_current',
      });
      expect(h.resolveCredential).not.toHaveBeenCalled();
      expect(h.createAdapter).not.toHaveBeenCalled();
      expect(h.transport).toEqual([]);
      expect(h.recordHealth).not.toHaveBeenCalled();
    },
  );

  it('records unhealthy and returns no receipt when the actual structured invocation fails its profile', async () => {
    const h = harness();
    h.respond.mockImplementationOnce(() => ({
      outcome: 'success',
      text: 'not-json',
      usage: { inputTokens: 3, outputTokens: 2 },
    }));
    await expect(h.runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
      reason: 'invocation_failed',
    });
    expect(h.transport).toEqual(['invoke']);
    expect(h.respond).toHaveBeenCalledTimes(1);
    expect(h.healthObservations).toEqual([{ status: 'unhealthy', completed: false, requests: 1 }]);
  });

  it('does not record healthy when a faulty stream has text but no completion event', async () => {
    const h = harness();
    h.stream.mockImplementationOnce(async function* () {
      yield { type: 'text_delta' as const, text: 'partial' };
    });
    await expect(h.runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
      reason: 'invocation_failed',
    });
    expect(h.recordHealth).toHaveBeenCalledTimes(1);
    expect(h.recordHealth.mock.calls[0]![1].status).toBe('unhealthy');
  });

  it('never returns a passing receipt when the health write or its commit fails', async () => {
    const h = harness();
    h.recordHealth.mockRejectedValueOnce(new Error(`${SECRET}: commit failed`));
    const error: unknown = await h.runtime
      .probe(TENANT, REFERENCE)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RegistryRuntimeError);
    expect(String(error)).not.toContain(SECRET);
    expect(h.respond).toHaveBeenCalledTimes(2);
    expect(h.transport).toEqual(['invoke', 'stream']);
  });

  it('checks an already cancelled probe before registry or credential access', async () => {
    const h = harness();
    const controller = new AbortController();
    controller.abort();
    await expect(h.runtime.probe(TENANT, REFERENCE, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(h.getSelection).not.toHaveBeenCalled();
    expect(h.resolveCredential).not.toHaveBeenCalled();
    expect(h.recordHealth).not.toHaveBeenCalled();
  });

  it('does not write health or run a profile after cancellation while resolving credentials', async () => {
    const h = harness();
    const entered = deferred<void>();
    const credential = deferred<string>();
    const controller = new AbortController();
    h.resolveCredential.mockImplementationOnce(async () => {
      entered.resolve();
      return credential.promise;
    });
    const result = h.runtime.probe(TENANT, REFERENCE, controller.signal);
    await entered.promise;
    controller.abort();
    await expect(result).rejects.toMatchObject({ reason: 'cancelled' });
    credential.resolve(SECRET);
    await Promise.resolve();
    expect(h.createAdapter).not.toHaveBeenCalled();
    expect(h.recordHealth).not.toHaveBeenCalled();
  });

  it('does not issue the stream request or record health after mid-profile cancellation', async () => {
    const h = harness();
    const controller = new AbortController();
    let requests = 0;
    h.setBeforeRequest(() => {
      requests += 1;
      if (requests === 2) controller.abort();
    });
    await expect(h.runtime.probe(TENANT, REFERENCE, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(h.transport).toEqual(['invoke']);
    expect(h.recordHealth).not.toHaveBeenCalled();
  });

  it('returns timeout without health success when a profile request never resolves', async () => {
    vi.useFakeTimers();
    const h = harness(selection(), 100);
    const entered = deferred<void>();
    const blocked = deferred<void>();
    h.setBeforeRequest(async () => {
      entered.resolve();
      await blocked.promise;
    });
    const { result, completion } = h.runtime.probeWithCompletion(TENANT, REFERENCE);
    const rejection = expect(result).rejects.toMatchObject({ reason: 'timeout' });
    const completed = vi.fn();
    void completion.then(completed);
    await entered.promise;
    await vi.advanceTimersByTimeAsync(100);
    await rejection;
    expect(completed).not.toHaveBeenCalled();
    blocked.resolve();
    await completion;
    expect(h.transport).toEqual([]);
    expect(h.recordHealth).not.toHaveBeenCalled();
  });

  it('keeps connection-test work pending after registry timeout until cleanup settles', async () => {
    vi.useFakeTimers();
    try {
      const h = harness(selection(), 100);
      const entered = deferred<void>();
      const blocked = deferred<void>();
      h.setBeforeRequest(async () => {
        entered.resolve();
        await blocked.promise;
      });
      let settled = false;
      const work = h.runtime.probeForConnectionTest(TENANT, REFERENCE);
      void work.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await entered.promise;
      await vi.advanceTimersByTimeAsync(100);
      expect(settled).toBe(false);
      blocked.resolve();
      await expect(work).rejects.toMatchObject({ reason: 'timeout' });
      expect(h.transport).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rechecks a managed revocation between profile requests and never sends the second request', async () => {
    const s = selection('anthropic');
    const h = harness(s);
    let requests = 0;
    h.setBeforeRequest(() => {
      requests += 1;
      if (requests === 2)
        h.setSelection({
          ...s,
          activationReview: { ...s.activationReview!, revokedAt: new Date().toISOString() },
        });
    });
    await expect(h.runtime.probe(TENANT, REFERENCE)).rejects.toMatchObject({
      reason: 'invocation_failed',
    });
    expect(h.transport).toEqual(['invoke']);
    expect(h.recordHealth).toHaveBeenCalledTimes(1);
    expect(h.recordHealth.mock.calls[0]![1].status).toBe('unhealthy');
  });

  it('expires the adapter authorization capability when a successful probe returns', async () => {
    const h = harness();
    await h.runtime.probe(TENANT, REFERENCE);
    const context = h.createAdapter.mock.calls[0]![3];
    const previousLoads = h.getSelection.mock.calls.length;
    await expect(context.authorize(new AbortController().signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(h.getSelection).toHaveBeenCalledTimes(previousLoads);
  });
});
