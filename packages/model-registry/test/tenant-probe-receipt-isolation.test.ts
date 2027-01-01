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

// Synthetic tenants, selections, credentials and transport only.
const TENANT_A = '10000000-0000-4000-8000-000000000001';
const TENANT_B = '10000000-0000-4000-8000-000000000002';
type TenantId = typeof TENANT_A | typeof TENANT_B;
const CONNECTION = '20000000-0000-4000-8000-000000000001';
const MODEL = '30000000-0000-4000-8000-000000000001';
const ALIAS = 'registered-shared-model';
const REFERENCE: RegistryModelReference = { modelId: MODEL, modelVersion: 3 };
const SECRET = 'synthetic-tenant-probe-secret';
const MOCK_FINGERPRINT = `sha256:${createHash('sha256').update('ctr-independent-provider/v1:mock').digest('hex')}`;

interface TenantFixture {
  readonly tenantId: TenantId;
  readonly invokeUsage: ProviderUsage;
  readonly streamUsage: ProviderUsage;
  readonly totalUsage: ProviderUsage;
}

const TENANT_FIXTURES: readonly TenantFixture[] = [
  {
    tenantId: TENANT_A,
    invokeUsage: { inputTokens: 11, outputTokens: 5 },
    streamUsage: { inputTokens: 7, outputTokens: 3 },
    totalUsage: { inputTokens: 18, outputTokens: 8 },
  },
  {
    tenantId: TENANT_B,
    invokeUsage: { inputTokens: 23, outputTokens: 13 },
    streamUsage: { inputTokens: 17, outputTokens: 9 },
    totalUsage: { inputTokens: 40, outputTokens: 22 },
  },
];

function key(tenantId: string, reference: RegistryModelReference): string {
  return `${tenantId}:${reference.modelId}:${reference.modelVersion}`;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function selectionFor(): RegistrySelection {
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
      id: REFERENCE.modelId,
      version: REFERENCE.modelVersion,
      connectionId: CONNECTION,
      connectionVersion: 2,
      modelAlias: ALIAS,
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
interface TenantController {
  readonly fixture: TenantFixture;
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
    TENANT_FIXTURES.map((fixture) => [key(fixture.tenantId, REFERENCE), selectionFor()]),
  );
  const controllers = new Map<string, TenantController>(
    TENANT_FIXTURES.map((fixture) => [
      key(fixture.tenantId, REFERENCE),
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
      tenant: string,
      reference: RegistryModelReference,
      _signal?: AbortSignal,
      _trackCompletion?: TrackTransactionCompletion,
    ) => structuredClone(selections.get(key(tenant, reference))),
  );
  const recordHealth = vi.fn(
    async (tenant: string, input: RegistryHealthInput, _signal?: AbortSignal) => {
      const controller = controllers.get(key(tenant, input));
      healthWrites.push({
        tenantId: tenant,
        input: structuredClone(input),
        streamCompleted: controller?.streamCompleted ?? false,
        requestsAtWrite: controller?.transport.length ?? 0,
      });
      const selectionKey = key(tenant, input);
      const current = selections.get(selectionKey);
      if (current)
        selections.set(selectionKey, {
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
      const controller = controllers.get(key(callContext.tenantId, callContext.reference));
      if (!controller) throw new Error('Unexpected tenant model reference');
      controller.context = callContext;
      const { fixture } = controller;
      const delegate = new MockProviderAdapter({
        provider: 'mock',
        respond: (request: ProviderRequest<unknown>) =>
          request.structuredOutput === undefined
            ? { outcome: 'success' as const, text: 'ok', usage: fixture.streamUsage }
            : {
                outcome: 'success' as const,
                text: controller.malformedStructured ? 'not-json' : '{"verdict":"ok"}',
                usage: fixture.invokeUsage,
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
                    if (options?.signal?.aborted) return { done: true as const, value: undefined };
                  }
                  const step = await inner.next();
                  if (!step.done && step.value.type === 'completed')
                    controller.streamCompleted = true;
                  return step;
                },
                async return() {
                  controller.streamReturned = true;
                  controller.releaseStream.resolve();
                  if (inner?.return) await inner.return();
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
    controllerFor: (fixture: TenantFixture) => controllers.get(key(fixture.tenantId, REFERENCE))!,
    selectionFor: (fixture: TenantFixture) => selections.get(key(fixture.tenantId, REFERENCE))!,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('tenant-isolated concurrent probe receipts for an identical model reference', () => {
  it('keeps usage, receipt, health and authorization isolated while one stream is held', async () => {
    const h = createHarness();
    const [held, first] = TENANT_FIXTURES;
    const heldCtrl = h.controllerFor(held);
    const firstCtrl = h.controllerFor(first);
    const heldProbe = h.runtime.probeWithCompletion(held.tenantId, REFERENCE);
    const firstProbe = h.runtime.probeWithCompletion(first.tenantId, REFERENCE);
    await Promise.all([heldCtrl.streamEntered.promise, firstCtrl.streamEntered.promise]);
    firstCtrl.releaseStream.resolve();
    const firstReceipt = await firstProbe.result;
    await firstProbe.completion;
    expect(firstReceipt).toMatchObject({ model: ALIAS, usage: first.totalUsage });
    expect(h.probeWrites).toEqual([
      {
        tenantId: first.tenantId,
        input: {
          ...REFERENCE,
          id: firstReceipt.receiptId,
          outcome: 'passed',
          checkedAt: firstReceipt.checkedAt,
          usage: first.totalUsage,
        },
      },
    ]);
    expect(h.healthWrites).toHaveLength(1);
    expect(h.healthWrites[0]).toMatchObject({
      tenantId: first.tenantId,
      input: { ...REFERENCE, status: 'healthy', checkedAt: firstReceipt.checkedAt },
      streamCompleted: true,
      requestsAtWrite: 2,
    });
    expect(h.selectionFor(held).model.health.status).toBe('unknown');
    expect(h.selectionFor(first).model.health.status).toBe('healthy');
    await expect(firstCtrl.context!.authorize(new AbortController().signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    await expect(
      heldCtrl.context!.authorize(new AbortController().signal),
    ).resolves.toBeUndefined();

    heldCtrl.releaseStream.resolve();
    const heldReceipt = await heldProbe.result;
    await heldProbe.completion;
    expect(heldReceipt.receiptId).not.toBe(firstReceipt.receiptId);
    expect(heldReceipt).toMatchObject({ model: ALIAS, usage: held.totalUsage });
    expect(h.probeWrites[1]).toEqual({
      tenantId: held.tenantId,
      input: {
        ...REFERENCE,
        id: heldReceipt.receiptId,
        outcome: 'passed',
        checkedAt: heldReceipt.checkedAt,
        usage: held.totalUsage,
      },
    });
    expect(h.healthWrites[1]).toMatchObject({
      tenantId: held.tenantId,
      input: { ...REFERENCE, status: 'healthy', checkedAt: heldReceipt.checkedAt },
      streamCompleted: true,
      requestsAtWrite: 2,
    });
    for (const write of h.healthWrites)
      expect(Date.parse(write.input.validUntil) - Date.parse(write.input.checkedAt)).toBe(300_000);
    expect(heldCtrl.transport).toEqual(['invoke', 'stream']);
    expect(firstCtrl.transport).toEqual(['invoke', 'stream']);
  });

  it('isolates one failed stream result and lets the other tenant complete', async () => {
    const h = createHarness();
    const [failed, survivor] = TENANT_FIXTURES;
    const failedCtrl = h.controllerFor(failed);
    const survivorCtrl = h.controllerFor(survivor);
    failedCtrl.malformedStructured = true;
    const survivorProbe = h.runtime.probeWithCompletion(survivor.tenantId, REFERENCE);
    await survivorCtrl.streamEntered.promise;
    const failedProbe = h.runtime.probeWithCompletion(failed.tenantId, REFERENCE);
    await expect(failedProbe.result).rejects.toMatchObject({ reason: 'invocation_failed' });
    await failedProbe.completion;
    expect(h.probeWrites[0]).toMatchObject({
      tenantId: failed.tenantId,
      input: { ...REFERENCE, outcome: 'failed', usage: null },
    });
    expect(h.healthWrites[0]).toMatchObject({
      tenantId: failed.tenantId,
      input: { ...REFERENCE, status: 'unhealthy' },
      streamCompleted: false,
      requestsAtWrite: 1,
    });
    expect(h.selectionFor(survivor).model.health.status).toBe('unknown');
    survivorCtrl.releaseStream.resolve();
    const receipt = await survivorProbe.result;
    await survivorProbe.completion;
    expect(receipt).toMatchObject({ model: ALIAS, usage: survivor.totalUsage });
    expect(h.probeWrites[1]).toEqual({
      tenantId: survivor.tenantId,
      input: {
        ...REFERENCE,
        id: receipt.receiptId,
        outcome: 'passed',
        checkedAt: receipt.checkedAt,
        usage: survivor.totalUsage,
      },
    });
    expect(h.healthWrites[1]).toMatchObject({
      tenantId: survivor.tenantId,
      input: { ...REFERENCE, status: 'healthy', checkedAt: receipt.checkedAt },
      streamCompleted: true,
      requestsAtWrite: 2,
    });
    expect(failedCtrl.transport).toEqual(['invoke']);
    expect(survivorCtrl.transport).toEqual(['invoke', 'stream']);
  });

  it('cancels only one tenant call, writes nothing for it and permits later independent probes', async () => {
    const h = createHarness();
    const [cancelled, survivor] = TENANT_FIXTURES;
    const cancelledCtrl = h.controllerFor(cancelled);
    const survivorCtrl = h.controllerFor(survivor);
    const cancelledAbort = new AbortController();
    const cancelledProbe = h.runtime.probeWithCompletion(
      cancelled.tenantId,
      REFERENCE,
      cancelledAbort.signal,
    );
    const survivorProbe = h.runtime.probeWithCompletion(survivor.tenantId, REFERENCE);
    await Promise.all([cancelledCtrl.streamEntered.promise, survivorCtrl.streamEntered.promise]);
    cancelledAbort.abort();
    await expect(cancelledProbe.result).rejects.toMatchObject({ reason: 'cancelled' });
    await cancelledProbe.completion;
    expect(cancelledCtrl.streamReturned).toBe(true);
    expect(h.probeWrites).toEqual([]);
    expect(h.healthWrites).toEqual([]);
    expect(h.selectionFor(cancelled).model.health.status).toBe('unknown');
    await expect(
      survivorCtrl.context!.authorize(new AbortController().signal),
    ).resolves.toBeUndefined();
    survivorCtrl.releaseStream.resolve();
    const receipt = await survivorProbe.result;
    await survivorProbe.completion;
    expect(receipt).toMatchObject({ model: ALIAS, usage: survivor.totalUsage });
    expect(h.probeWrites).toEqual([
      {
        tenantId: survivor.tenantId,
        input: {
          ...REFERENCE,
          id: receipt.receiptId,
          outcome: 'passed',
          checkedAt: receipt.checkedAt,
          usage: survivor.totalUsage,
        },
      },
    ]);
    expect(h.healthWrites).toHaveLength(1);
    expect(h.healthWrites[0]).toMatchObject({
      tenantId: survivor.tenantId,
      input: { ...REFERENCE, status: 'healthy', checkedAt: receipt.checkedAt },
      streamCompleted: true,
      requestsAtWrite: 2,
    });

    const later = h.runtime.probeWithCompletion(cancelled.tenantId, REFERENCE);
    const laterCtrl = h.controllerFor(cancelled);
    await laterCtrl.streamEntered.promise;
    laterCtrl.releaseStream.resolve();
    const laterReceipt = await later.result;
    await later.completion;
    expect(laterReceipt).toMatchObject({ model: ALIAS, usage: cancelled.totalUsage });
    expect(h.probeWrites[1]).toMatchObject({
      tenantId: cancelled.tenantId,
      input: {
        ...REFERENCE,
        id: laterReceipt.receiptId,
        outcome: 'passed',
        usage: cancelled.totalUsage,
      },
    });
    expect(h.healthWrites[1]).toMatchObject({
      tenantId: cancelled.tenantId,
      input: { ...REFERENCE, status: 'healthy', checkedAt: laterReceipt.checkedAt },
      streamCompleted: true,
      requestsAtWrite: 4,
    });
    expect(laterCtrl.transport).toEqual(['invoke', 'stream', 'invoke', 'stream']);
  });
});
