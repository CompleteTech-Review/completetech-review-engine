import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type {
  ModelRegistryStore,
  RegistryConnectionRecord,
  RegistryModelReference,
  RegistryProbeInput,
  RegistrySelection,
  TrackTransactionCompletion,
} from '@ctr/db';
import { MockProviderAdapter } from '@ctr/review';
import { RegistryRuntime, type ApprovedRegistryProvider } from '../src/runtime.js';

const TENANT_A = '10000000-0000-4000-8000-000000000001';
const TENANT_B = '10000000-0000-4000-8000-000000000002';
const MODEL_A = '30000000-0000-4000-8000-000000000001';
const MODEL_B = '30000000-0000-4000-8000-000000000002';
const REF_A = { modelId: MODEL_A, modelVersion: 4 };
const REF_B = { modelId: MODEL_B, modelVersion: 9 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function selection(reference: RegistryModelReference): RegistrySelection {
  const connection: RegistryConnectionRecord = {
    id: `20000000-0000-4000-8000-${reference.modelId.slice(-12)}`,
    version: reference.modelVersion,
    providerId: 'mock',
    endpointOrigin: 'mock://local',
    vaultReference: 'vault://synthetic/probe-write-test',
    providerFingerprint: `sha256:${createHash('sha256').update('ctr-independent-provider/v1:mock').digest('hex')}`,
    enabled: true,
    revoked: false,
  };
  return {
    connection,
    model: {
      id: reference.modelId,
      version: reference.modelVersion,
      connectionId: connection.id,
      connectionVersion: connection.version,
      modelAlias: `synthetic-${reference.modelId.slice(-1)}`,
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

function harness(failFirstProbe = false, detachWriteAndAbort?: AbortController) {
  let failNextResponse = failFirstProbe;
  const selections = new Map<string, RegistrySelection>([
    [`${TENANT_A}:${MODEL_A}:4`, selection(REF_A)],
    [`${TENANT_B}:${MODEL_B}:9`, selection(REF_B)],
  ]);
  const pendingWrites: ReturnType<typeof deferred<void>>[] = [];
  const writes: { tenantId: string; input: RegistryProbeInput }[] = [];
  const completions: Promise<void>[] = [];
  const unused = async (): Promise<never> => {
    throw new Error('Unexpected registry operation');
  };
  const store: ModelRegistryStore = {
    getSelection: async (tenantId, reference) =>
      selections.get(`${tenantId}:${reference.modelId}:${reference.modelVersion}`),
    recordProbe: async (tenantId, input, _signal, track?: TrackTransactionCompletion) => {
      writes.push({ tenantId, input });
      const write = deferred<void>();
      pendingWrites.push(write);
      // The store ignores cancellation once it has accepted the write.
      const committed = write.promise;
      track?.(committed);
      completions.push(committed);
      if (detachWriteAndAbort) {
        detachWriteAndAbort.abort();
        return;
      }
      await committed;
    },
    recordHealth: unused,
    listProbes: unused,
    registerConnection: unused,
    registerModel: unused,
    setConnectionEnabled: unused,
    revokeConnection: unused,
    setModelEnabled: unused,
  };
  const adapter = new MockProviderAdapter({
    provider: 'mock',
    respond: () => {
      if (failNextResponse) {
        failNextResponse = false;
        throw new Error('synthetic provider failure');
      }
      return {
        outcome: 'success' as const,
        text: '{"verdict":"ok"}',
        usage: { inputTokens: 11, outputTokens: 7 },
      };
    },
  });
  const binding: ApprovedRegistryProvider = {
    providerId: 'mock',
    endpointOrigin: 'mock://local',
    requiresCredential: false,
    createAdapter: async () => adapter,
  };
  return {
    runtime: new RegistryRuntime({ store, providers: [binding], resolveCredential: unused }),
    writes,
    pendingWrites,
    completions,
  };
}

describe('probe receipt writes after caller interruption', () => {
  it.each([
    { outcome: 'passed', settlement: 'resolve' },
    { outcome: 'passed', settlement: 'reject' },
    { outcome: 'failed', settlement: 'resolve' },
    { outcome: 'failed', settlement: 'reject' },
  ] as const)(
    'keeps cancellation authoritative for a $outcome receipt when its write later $settlement',
    async ({ outcome, settlement }) => {
      const h = harness(outcome === 'failed');
      const controller = new AbortController();
      const first = h.runtime.probeWithCompletion(TENANT_A, REF_A, controller.signal);
      await vi.waitFor(() => expect(h.writes).toHaveLength(1));

      const second = h.runtime.probeWithCompletion(TENANT_B, REF_B);
      await vi.waitFor(() => expect(h.writes).toHaveLength(2));
      const secondReceipt = h.writes[1]!;
      expect(secondReceipt.tenantId).toBe(TENANT_B);
      expect(secondReceipt.input).toMatchObject({
        modelId: MODEL_B,
        modelVersion: 9,
        outcome: 'passed',
      });
      h.pendingWrites[1]!.resolve();
      const receipt = await second.result;
      expect(receipt).toMatchObject({
        receiptId: secondReceipt.input.id,
        usage: { inputTokens: 22, outputTokens: 14 },
      });
      await second.completion;

      controller.abort();
      const cancelled = expect(first.result).rejects.toMatchObject({ reason: 'cancelled' });
      if (settlement === 'resolve') h.pendingWrites[0]!.resolve();
      else h.pendingWrites[0]!.reject(new Error('synthetic late store rejection'));
      await cancelled;
      if (settlement === 'resolve') await expect(first.completion).resolves.toBeUndefined();
      else await expect(first.completion).rejects.toMatchObject({ reason: 'unavailable' });

      expect(h.writes).toHaveLength(2);
      expect(h.writes[0]).toMatchObject({
        tenantId: TENANT_A,
        input: { modelId: MODEL_A, modelVersion: 4, outcome },
      });
      expect(h.completions).toHaveLength(2);
    },
  );

  it('drains an accepted store write before scheduled completion settles', async () => {
    const controller = new AbortController();
    const h = harness(false, controller);
    const probe = h.runtime.probeWithCompletion(TENANT_A, REF_A, controller.signal);
    const cancelled = expect(probe.result).rejects.toMatchObject({ reason: 'cancelled' });
    await vi.waitFor(() => expect(h.writes).toHaveLength(1));
    let drained = false;
    void probe.completion.then(() => {
      drained = true;
    });
    await cancelled;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);
    h.pendingWrites[0]!.resolve();
    await probe.completion;
    expect(drained).toBe(true);
    expect(h.completions).toHaveLength(1);
  });
});
