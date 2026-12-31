import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkProviderRequest,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderStreamRequest,
  type ProviderUsage,
} from '@ctr/core';
import {
  type ModelRegistryStore,
  type RegistryConnectionRecord,
  type RegistryHealthInput,
  type RegistryModelReference,
  type RegistryProbeInput,
  type RegistrySelection,
  type TrackTransactionCompletion,
} from '@ctr/db';
import { MockProviderAdapter } from '@ctr/review';
import {
  RegistryRuntime,
  type ApprovedRegistryProvider,
  type RegistryProviderCallContext,
} from '../src/runtime.js';

// All selections, credentials and transport counters below are synthetic.
// No live vendor request, external vault or real terms approval is represented.
const TENANT = '10000000-0000-4000-8000-000000000001';
const CONNECTION = '20000000-0000-4000-8000-000000000001';
const MODEL = '30000000-0000-4000-8000-000000000001';
const SECRET = 'synthetic-concurrent-probe-secret';
const MOCK_FINGERPRINT = `sha256:${createHash('sha256').update('ctr-independent-provider/v1:mock').digest('hex')}`;

interface ModelFixture {
  readonly key: 'v3' | 'v4';
  readonly reference: RegistryModelReference;
  readonly alias: string;
  readonly invokeUsage: ProviderUsage;
  readonly streamUsage: ProviderUsage;
  readonly totalUsage: ProviderUsage;
}

const MODEL_V3: ModelFixture = {
  key: 'v3',
  reference: { modelId: MODEL, modelVersion: 3 },
  alias: 'registered-probe-model-v3',
  invokeUsage: { inputTokens: 11, outputTokens: 5 },
  streamUsage: { inputTokens: 7, outputTokens: 3 },
  totalUsage: { inputTokens: 18, outputTokens: 8 },
};

const MODEL_V4: ModelFixture = {
  key: 'v4',
  reference: { modelId: MODEL, modelVersion: 4 },
  alias: 'registered-probe-model-v4',
  invokeUsage: { inputTokens: 23, outputTokens: 13 },
  streamUsage: { inputTokens: 17, outputTokens: 9 },
  totalUsage: { inputTokens: 40, outputTokens: 22 },
};

const FIXTURES = [MODEL_V3, MODEL_V4] as const;

function refKey(reference: RegistryModelReference): string {
  return `${reference.modelId}:${reference.modelVersion}`;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function selectionFor(fixture: ModelFixture): RegistrySelection {
  return {
    connection: {
      id: CONNECTION,
      version: 2,
      providerId: 'mock',
      endpointOrigin: 'mock://local',
      vaultReference: 'vault://synthetic/probe-key',
      providerFingerprint: MOCK_FINGERPRINT,
      enabled: true,
      revoked: false,
    },
    model: {
      id: fixture.reference.modelId,
      version: fixture.reference.modelVersion,
      connectionId: CONNECTION,
      connectionVersion: 2,
      modelAlias: fixture.alias,
      capabilities: { streaming: true, structuredOutput: true },
      contextWindow: 2048,
      maxOutputTokens: 64,
      promptCompatibility: 'plain-text/v1',
      enabled: true,
      health: { status: 'unknown', checkedAt: null, validUntil: null },
    },
    activationReview: null,
  };
}

interface ProbeWriteEntry {
  readonly tenantId: string;
  readonly input: RegistryProbeInput;
}

interface HealthWriteEntry {
  readonly tenantId: string;
  readonly input: RegistryHealthInput;
  readonly streamCompleted: boolean;
  readonly requestsAtWrite: number;
}

interface ModelController {
  readonly fixture: ModelFixture;
  readonly streamEntered: ReturnType<typeof deferred<void>>;
  readonly releaseStream: ReturnType<typeof deferred<void>>;
  readonly transport: ('invoke' | 'stream')[];
  malformedStructured: boolean;
  streamCompleted: boolean;
  streamReturned: boolean;
  context: RegistryProviderCallContext | undefined;
}

function createHarness(timeoutMs = 5000) {
  const selections = new Map<string, RegistrySelection>(
    FIXTURES.map((fixture) => [refKey(fixture.reference), selectionFor(fixture)]),
  );
  const controllers = new Map<string, ModelController>(
    FIXTURES.map((fixture) => [
      refKey(fixture.reference),
      {
        fixture,
        streamEntered: deferred<void>(),
        releaseStream: deferred<void>(),
        transport: [],
        malformedStructured: false,
        streamCompleted: false,
        streamReturned: false,
        context: undefined,
      },
    ]),
  );

  const probeWrites: ProbeWriteEntry[] = [];
  const healthWrites: HealthWriteEntry[] = [];

  const unused = async (): Promise<never> => {
    throw new Error('Unexpected admin operation');
  };

  const getSelection = vi.fn(
    async (
      _tenant: string,
      reference: RegistryModelReference,
      _signal?: AbortSignal,
      _trackCompletion?: TrackTransactionCompletion,
    ) => structuredClone(selections.get(refKey(reference))),
  );

  const recordHealth = vi.fn(
    async (tenant: string, input: RegistryHealthInput, _signal?: AbortSignal) => {
      const key = refKey(input);
      const controller = controllers.get(key);
      healthWrites.push({
        tenantId: tenant,
        input: structuredClone(input),
        streamCompleted: controller?.streamCompleted ?? false,
        requestsAtWrite: controller?.transport.length ?? 0,
      });
      const current = selections.get(key);
      if (current) {
        selections.set(key, {
          ...current,
          model: {
            ...current.model,
            health: {
              status: input.status,
              checkedAt: input.checkedAt,
              validUntil: input.validUntil,
            },
          },
        });
      }
    },
  );

  const recordProbe = vi.fn(
    async (
      tenant: string,
      input: RegistryProbeInput,
      signal?: AbortSignal,
      _trackCompletion?: TrackTransactionCompletion,
    ) => {
      probeWrites.push({ tenantId: tenant, input: structuredClone(input) });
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

  const resolveCredential = vi.fn(async (_reference: string, _signal: AbortSignal) => SECRET);

  const createAdapter = vi.fn(
    async (
      _connection: RegistryConnectionRecord,
      _credential: string | undefined,
      _signal: AbortSignal,
      callContext: RegistryProviderCallContext,
    ): Promise<ProviderAdapter> => {
      const controller = controllers.get(refKey(callContext.reference));
      if (!controller) throw new Error('Unexpected model reference');
      controller.context = callContext;
      const { fixture } = controller;
      const delegate = new MockProviderAdapter({
        provider: 'mock',
        respond: (request: ProviderRequest<unknown>) => {
          if (request.structuredOutput === undefined) {
            return { outcome: 'success' as const, text: 'ok', usage: fixture.streamUsage };
          }
          return {
            outcome: 'success' as const,
            text: controller.malformedStructured ? 'not-json' : '{"verdict":"ok"}',
            usage: fixture.invokeUsage,
          };
        },
      });
      return {
        provider: delegate.provider,
        capabilities: delegate.capabilities,
        async invoke<T = never>(
          request: ProviderRequest<T>,
          options?: ProviderCallOptions,
        ): Promise<ProviderResponse<T>> {
          if (options?.signal?.aborted) return delegate.invoke(request, options);
          try {
            checkProviderRequest(delegate.provider, delegate.capabilities, request, 'invoke');
          } catch {
            return delegate.invoke(request, options);
          }
          await callContext.authorize(options?.signal ?? new AbortController().signal);
          controller.transport.push('invoke');
          return delegate.invoke(request, options);
        },
        stream(request: ProviderStreamRequest, options?: ProviderCallOptions) {
          let inner: AsyncIterator<Awaited<ReturnType<AsyncIterator<unknown>['next']>>['value']>;
          let released = false;
          let yieldedDelta = false;
          const waitForReleaseOrAbort = () =>
            new Promise<void>((resolve) => {
              const signal = options?.signal;
              if (signal?.aborted) {
                resolve();
                return;
              }
              const onAbort = () => resolve();
              signal?.addEventListener('abort', onAbort, { once: true });
              void controller.releaseStream.promise.then(() => {
                signal?.removeEventListener('abort', onAbort);
                resolve();
              });
            });
          return {
            [Symbol.asyncIterator]() {
              return {
                async next() {
                  if (!inner) {
                    await callContext.authorize(options?.signal ?? new AbortController().signal);
                    controller.transport.push('stream');
                    inner = delegate.stream(request, options)[Symbol.asyncIterator]();
                  }
                  if (!yieldedDelta) {
                    yieldedDelta = true;
                    controller.streamEntered.resolve();
                    return {
                      done: false as const,
                      value: { type: 'text_delta' as const, text: 'ok' },
                    };
                  }
                  if (!released) {
                    released = true;
                    await waitForReleaseOrAbort();
                    if (options?.signal?.aborted) {
                      return { done: true as const, value: undefined };
                    }
                  }
                  const step = await inner.next();
                  if (!step.done && step.value.type === 'completed') {
                    controller.streamCompleted = true;
                  }
                  return step;
                },
                async return() {
                  controller.streamReturned = true;
                  controller.releaseStream.resolve();
                  if (inner?.return) {
                    await inner.return();
                  }
                  return { done: true as const, value: undefined };
                },
              };
            },
          };
        },
      };
    },
  );

  const binding: ApprovedRegistryProvider = {
    providerId: 'mock',
    endpointOrigin: 'mock://local',
    requiresCredential: true,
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
    selections,
    probeWrites,
    healthWrites,
    getSelection,
    recordHealth,
    recordProbe,
    controllerFor: (fixture: ModelFixture) => controllers.get(refKey(fixture.reference))!,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('concurrent probe receipts across model versions', () => {
  it.each([
    ['v3 held open while v4 completes first', MODEL_V3, MODEL_V4],
    ['v4 held open while v3 completes first', MODEL_V4, MODEL_V3],
  ] as const)(
    'attributes receipts and health writes to each admitted version (%s)',
    async (_label, held, first) => {
      const h = createHarness();
      const heldCtrl = h.controllerFor(held);
      const firstCtrl = h.controllerFor(first);

      const heldProbe = h.runtime.probeWithCompletion(TENANT, held.reference);
      const firstProbe = h.runtime.probeWithCompletion(TENANT, first.reference);

      // Wait until both probes have entered their stream and yielded a delta.
      await Promise.all([heldCtrl.streamEntered.promise, firstCtrl.streamEntered.promise]);

      // Release only the first-to-finish stream while holding the other open.
      firstCtrl.releaseStream.resolve();
      const firstReceipt = await firstProbe.result;
      await firstProbe.completion;

      expect(firstReceipt).toMatchObject({
        profile: 'ctr-provider-text-json/v1',
        evidence: 'adapter-invocation',
        provider: 'mock',
        model: first.alias,
        checks: [
          'invalid_request_rejection',
          'pre_cancel_rejection',
          'structured_invoke',
          'stream_completion',
        ],
        unsupported: ['tool_calls'],
        notExercised: ['live_error_conditions', 'cache_hit', 'terms_eligibility', 'retention'],
        usage: first.totalUsage,
      });

      // Only the completed version has probe/health writes; the held version stays unknown.
      expect(h.probeWrites).toHaveLength(1);
      expect(h.probeWrites[0]).toEqual({
        tenantId: TENANT,
        input: {
          ...first.reference,
          id: firstReceipt.receiptId,
          outcome: 'passed',
          checkedAt: firstReceipt.checkedAt,
          usage: first.totalUsage,
        },
      });
      expect(h.healthWrites).toHaveLength(1);
      expect(h.healthWrites[0]).toMatchObject({
        tenantId: TENANT,
        input: { ...first.reference, status: 'healthy', checkedAt: firstReceipt.checkedAt },
        streamCompleted: true,
        requestsAtWrite: 2,
      });
      expect(h.selections.get(refKey(held.reference))!.model.health.status).toBe('unknown');
      expect(h.selections.get(refKey(first.reference))!.model.health.status).toBe('healthy');

      // Completed probe's authorize handle is expired while the held probe can still authorize.
      await expect(
        firstCtrl.context!.authorize(new AbortController().signal),
      ).rejects.toMatchObject({ reason: 'cancelled' });
      await expect(
        heldCtrl.context!.authorize(new AbortController().signal),
      ).resolves.toBeUndefined();

      // Now release the held stream and confirm its independent attribution.
      heldCtrl.releaseStream.resolve();
      const heldReceipt = await heldProbe.result;
      await heldProbe.completion;

      expect(heldReceipt.receiptId).not.toBe(firstReceipt.receiptId);
      expect(heldReceipt).toMatchObject({
        profile: 'ctr-provider-text-json/v1',
        evidence: 'adapter-invocation',
        provider: 'mock',
        model: held.alias,
        usage: held.totalUsage,
      });

      expect(h.probeWrites).toHaveLength(2);
      expect(h.probeWrites[1]).toEqual({
        tenantId: TENANT,
        input: {
          ...held.reference,
          id: heldReceipt.receiptId,
          outcome: 'passed',
          checkedAt: heldReceipt.checkedAt,
          usage: held.totalUsage,
        },
      });
      expect(h.healthWrites).toHaveLength(2);
      expect(h.healthWrites[1]).toMatchObject({
        tenantId: TENANT,
        input: { ...held.reference, status: 'healthy', checkedAt: heldReceipt.checkedAt },
        streamCompleted: true,
        requestsAtWrite: 2,
      });
      for (const write of h.healthWrites) {
        expect(Date.parse(write.input.validUntil) - Date.parse(write.input.checkedAt)).toBe(
          300_000,
        );
      }
      expect(heldCtrl.transport).toEqual(['invoke', 'stream']);
      expect(firstCtrl.transport).toEqual(['invoke', 'stream']);
      expect(heldCtrl.streamReturned).toBe(true);
      expect(firstCtrl.streamReturned).toBe(true);
      await expect(heldCtrl.context!.authorize(new AbortController().signal)).rejects.toMatchObject(
        { reason: 'cancelled' },
      );
    },
  );

  it.each([
    ['v3 malformed while v4 succeeds', MODEL_V3, MODEL_V4],
    ['v4 malformed while v3 succeeds', MODEL_V4, MODEL_V3],
  ] as const)(
    'isolates a malformed structured response and preserves the surviving receipt (%s)',
    async (_label, failed, survivor) => {
      const h = createHarness();
      const failedCtrl = h.controllerFor(failed);
      const survivorCtrl = h.controllerFor(survivor);
      failedCtrl.malformedStructured = true;

      const survivorProbe = h.runtime.probeWithCompletion(TENANT, survivor.reference);
      await survivorCtrl.streamEntered.promise;

      const failedProbe = h.runtime.probeWithCompletion(TENANT, failed.reference);
      await expect(failedProbe.result).rejects.toMatchObject({ reason: 'invocation_failed' });
      await failedProbe.completion;

      expect(failedCtrl.transport).toEqual(['invoke']);
      expect(failedCtrl.streamCompleted).toBe(false);
      await expect(
        failedCtrl.context!.authorize(new AbortController().signal),
      ).rejects.toMatchObject({ reason: 'cancelled' });

      // Failed version gets a failed probe record and unhealthy observation, never a pass.
      expect(h.probeWrites).toHaveLength(1);
      expect(h.probeWrites[0]).toMatchObject({
        tenantId: TENANT,
        input: {
          ...failed.reference,
          outcome: 'failed',
          usage: null,
        },
      });
      expect(h.healthWrites).toHaveLength(1);
      expect(h.healthWrites[0]).toMatchObject({
        tenantId: TENANT,
        input: { ...failed.reference, status: 'unhealthy' },
        streamCompleted: false,
        requestsAtWrite: 1,
      });
      expect(h.selections.get(refKey(survivor.reference))!.model.health.status).toBe('unknown');

      // Surviving probe completes cleanly with its own distinct receipt and health write.
      survivorCtrl.releaseStream.resolve();
      const survivorReceipt = await survivorProbe.result;
      await survivorProbe.completion;

      expect(survivorReceipt).toMatchObject({
        profile: 'ctr-provider-text-json/v1',
        evidence: 'adapter-invocation',
        provider: 'mock',
        model: survivor.alias,
        usage: survivor.totalUsage,
      });
      expect(h.probeWrites).toHaveLength(2);
      expect(h.probeWrites[1]).toEqual({
        tenantId: TENANT,
        input: {
          ...survivor.reference,
          id: survivorReceipt.receiptId,
          outcome: 'passed',
          checkedAt: survivorReceipt.checkedAt,
          usage: survivor.totalUsage,
        },
      });
      expect(
        h.probeWrites.filter(
          (w) =>
            w.input.modelId === failed.reference.modelId &&
            w.input.modelVersion === failed.reference.modelVersion &&
            w.input.outcome === 'passed',
        ),
      ).toEqual([]);
      expect(h.healthWrites[1]).toMatchObject({
        tenantId: TENANT,
        input: { ...survivor.reference, status: 'healthy', checkedAt: survivorReceipt.checkedAt },
        streamCompleted: true,
        requestsAtWrite: 2,
      });
      expect(survivorCtrl.transport).toEqual(['invoke', 'stream']);
      expect(survivorCtrl.streamReturned).toBe(true);
      await expect(
        survivorCtrl.context!.authorize(new AbortController().signal),
      ).rejects.toMatchObject({ reason: 'cancelled' });
    },
  );

  it.each([
    ['v3 cancelled while v4 succeeds', MODEL_V3, MODEL_V4],
    ['v4 cancelled while v3 succeeds', MODEL_V4, MODEL_V3],
  ] as const)(
    'cleans up a cancelled probe without writing a record and preserves the survivor (%s)',
    async (_label, cancelled, survivor) => {
      const h = createHarness();
      const cancelledCtrl = h.controllerFor(cancelled);
      const survivorCtrl = h.controllerFor(survivor);
      const cancelledAbort = new AbortController();
      const survivorAbort = new AbortController();

      const cancelledProbe = h.runtime.probeWithCompletion(
        TENANT,
        cancelled.reference,
        cancelledAbort.signal,
      );
      const survivorProbe = h.runtime.probeWithCompletion(
        TENANT,
        survivor.reference,
        survivorAbort.signal,
      );

      await Promise.all([cancelledCtrl.streamEntered.promise, survivorCtrl.streamEntered.promise]);

      cancelledAbort.abort();
      await expect(cancelledProbe.result).rejects.toMatchObject({ reason: 'cancelled' });
      await cancelledProbe.completion;

      expect(cancelledCtrl.streamReturned).toBe(true);
      expect(cancelledCtrl.streamCompleted).toBe(false);
      await expect(
        cancelledCtrl.context!.authorize(new AbortController().signal),
      ).rejects.toMatchObject({ reason: 'cancelled' });
      expect(h.probeWrites).toEqual([]);
      expect(h.healthWrites).toEqual([]);
      expect(h.selections.get(refKey(cancelled.reference))!.model.health.status).toBe('unknown');

      // Survivor remains unaffected and completes with its own receipt and writes.
      await expect(
        survivorCtrl.context!.authorize(new AbortController().signal),
      ).resolves.toBeUndefined();
      survivorCtrl.releaseStream.resolve();
      const survivorReceipt = await survivorProbe.result;
      await survivorProbe.completion;

      expect(survivorReceipt).toMatchObject({
        profile: 'ctr-provider-text-json/v1',
        evidence: 'adapter-invocation',
        provider: 'mock',
        model: survivor.alias,
        usage: survivor.totalUsage,
      });
      expect(h.probeWrites).toEqual([
        {
          tenantId: TENANT,
          input: {
            ...survivor.reference,
            id: survivorReceipt.receiptId,
            outcome: 'passed',
            checkedAt: survivorReceipt.checkedAt,
            usage: survivor.totalUsage,
          },
        },
      ]);
      expect(h.healthWrites).toHaveLength(1);
      expect(h.healthWrites[0]).toMatchObject({
        tenantId: TENANT,
        input: { ...survivor.reference, status: 'healthy', checkedAt: survivorReceipt.checkedAt },
        streamCompleted: true,
        requestsAtWrite: 2,
      });
      expect(survivorCtrl.streamReturned).toBe(true);
      await expect(
        survivorCtrl.context!.authorize(new AbortController().signal),
      ).rejects.toMatchObject({ reason: 'cancelled' });
    },
  );
});
