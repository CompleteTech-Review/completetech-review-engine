import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelRegistryStore, RegistrySelection, ValidatedAgentManifestRecord } from '@ctr/db';
import { MockProviderAdapter } from '@ctr/review';
import { RegistryRuntime } from '../src/runtime.js';
import {
  executeSpecialistStage,
  type SpecialistStageDependencies,
  type TrustedSpecialistStageBinding,
} from '../src/specialist-stage.js';

const BASE_NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const id = '00000000-0000-0000-0000-000000000001';
const headSha = 'a'.repeat(40);
const contextBinding = {
  tenantId: id,
  runId: id,
  snapshotId: id,
  repositoryId: id,
  pullNumber: 1,
  headSha,
  app: 'review' as const,
  installationId: id,
  githubAppId: 1,
  githubInstallationId: 2,
  githubRepositoryId: 3,
  owner: 'owner',
  repo: 'repo',
};
const document = JSON.stringify({
  schemaVersion: 1,
  app: 'review',
  installationId: 2,
  repositoryId: 3,
  owner: 'owner',
  repo: 'repo',
  pullNumber: 1,
  headSha,
  baseSha: headSha,
  mergeBaseSha: headSha,
  files: [],
  diff: '',
});
const {
  githubInstallationId: _i,
  githubRepositoryId: _r,
  owner: _o,
  repo: _p,
  ...captureBinding
} = contextBinding;
const capture = {
  ...captureBinding,
  document,
  contentHash: createHash('sha256').update(document).digest('hex'),
};
const manifestDocument: ValidatedAgentManifestRecord['document'] = {
  schemaVersion: 1,
  key: 'test-agent',
  name: 'Test agent',
  version: '1.0.0',
  scope: 'Synthetic review',
  disciplines: ['security'],
  applicability: { paths: ['**'], languages: [], changeSignals: [] },
  evidenceByTier: { '0': [], '1': [], '2': [] },
  rubricRef: { key: 'test-rubric', version: '1.0.0' },
  interviewRubricRef: null,
  severityMap: {},
  budgetWeight: 1,
  budget: { maxTurns: 1, maxInputTokens: 1000, maxOutputTokens: 1000, timeoutMs: 10000 },
  fusion: { eligible: false, attribution: 'per-agent' },
  defaultPreset: { key: 'test-preset', version: '1.0.0' },
  workflowRef: { key: 'test-workflow', version: '1.0.0' },
  outputs: ['findings'],
};
const manifest: ValidatedAgentManifestRecord = {
  id,
  key: manifestDocument.key,
  version: manifestDocument.version,
  name: manifestDocument.name,
  checksum: 'trusted',
  document: manifestDocument,
};
const binding: TrustedSpecialistStageBinding = {
  tenantId: id,
  runId: id,
  runAgentId: id,
  headSha,
  stage: 'review',
  manifest,
  contextPolicy: 'shared-prefix-only/v1',
  reference: { modelId: id, modelVersion: 1 },
  maxInputTokens: 100,
  maxOutputTokens: 50,
  timeoutMs: 1000,
  contextBudgetBytes: 100000,
};
const request = { tenantId: id, runId: id, runAgentId: id, headSha, stage: 'review' };
const finding = {
  id: '1',
  fingerprint: '1',
  agentId: manifest.key,
  title: 'Issue',
  body: 'Description',
  severity: 'low' as const,
  evidenceLevel: 'model_inferred' as const,
  confidence: 0.8,
  file: 'file.ts',
  status: 'open' as const,
  headSha,
};

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function makeSelection(
  overrides?: Readonly<{ connectionEnabled?: boolean; modelEnabled?: boolean }>,
): RegistrySelection {
  return {
    activationReview: null,
    connection: {
      id,
      version: 1,
      providerId: 'mock',
      endpointOrigin: 'mock://local',
      vaultReference: 'vault://unused',
      providerFingerprint: `sha256:${createHash('sha256').update('ctr-independent-provider/v1:mock').digest('hex')}`,
      enabled: overrides?.connectionEnabled ?? true,
      revoked: false,
    },
    model: {
      id,
      version: 1,
      connectionId: id,
      connectionVersion: 1,
      modelAlias: 'test-model',
      capabilities: { streaming: true, structuredOutput: true },
      contextWindow: 1024,
      maxOutputTokens: 100,
      promptCompatibility: 'ctr-review/v1',
      enabled: overrides?.modelEnabled ?? true,
      health: {
        status: 'healthy',
        checkedAt: new Date(BASE_NOW - 1000).toISOString(),
        validUntil: new Date(BASE_NOW + 60000).toISOString(),
      },
    },
  };
}

function makeStageDeps(runtime: RegistryRuntime): SpecialistStageDependencies {
  return {
    reader: { read: vi.fn(async () => ({ binding: contextBinding, capture })) },
    repository: { getOrCreate: async (_key, create) => create() },
    preflightInputTokens: vi.fn(async () => 80),
    runtime,
  };
}

function unused(): Promise<never> {
  return Promise.reject(new Error('unexpected store or credential operation'));
}

function createControlledHarness() {
  const phases: string[] = [];
  let selectionHandler: (
    callIndex: number,
    signal: AbortSignal,
  ) => Promise<RegistrySelection | undefined> = async () => makeSelection();
  let adapterHandler: (
    callIndex: number,
    signal: AbortSignal,
  ) => Promise<MockProviderAdapter> = async () => new MockProviderAdapter({ respond });

  let selectionCallCount = 0;
  let adapterCallCount = 0;

  const respond = vi.fn(() => ({
    outcome: 'success' as const,
    text: JSON.stringify({ findings: [finding] }),
    usage: { inputTokens: 75, outputTokens: 20 },
  }));

  const getSelection = vi.fn(
    (
      _tenantId: string,
      _reference: TrustedSpecialistStageBinding['reference'],
      signal: AbortSignal,
    ) => {
      selectionCallCount += 1;
      phases.push(`selection:${selectionCallCount}`);
      return selectionHandler(selectionCallCount, signal);
    },
  );

  const createAdapter = vi.fn((_connection: unknown, _credential: unknown, signal: AbortSignal) => {
    adapterCallCount += 1;
    phases.push(`adapter:${adapterCallCount}`);
    return adapterHandler(adapterCallCount, signal);
  });

  const store: ModelRegistryStore = {
    getSelection,
    registerConnection: unused,
    registerModel: unused,
    setConnectionEnabled: unused,
    revokeConnection: unused,
    setModelEnabled: unused,
    recordHealth: unused,
    recordProbe: unused,
    listProbes: unused,
  };

  const runtime = new RegistryRuntime({
    store,
    providers: [
      {
        providerId: 'mock',
        endpointOrigin: 'mock://local',
        requiresCredential: false,
        createAdapter,
      },
    ],
    resolveCredential: unused,
    timeoutMs: 5000,
  });

  const resetToImmediate = () => {
    selectionHandler = async () => makeSelection();
    adapterHandler = async () => new MockProviderAdapter({ respond });
  };

  return {
    runtime,
    phases,
    respond,
    getSelection,
    createAdapter,
    setSelectionHandler: (fn: typeof selectionHandler) => {
      selectionHandler = fn;
    },
    setAdapterHandler: (fn: typeof adapterHandler) => {
      adapterHandler = fn;
    },
    resetToImmediate,
    async expectSubsequentValidStage() {
      resetToImmediate();
      const selectionBefore = getSelection.mock.calls.length;
      const adapterBefore = createAdapter.mock.calls.length;
      const respondBefore = respond.mock.calls.length;

      const result = await executeSpecialistStage(binding, request, makeStageDeps(runtime));
      expect(result).toEqual({
        status: 'completed',
        findings: [finding],
        usage: { inputTokens: 75, outputTokens: 20 },
      });
      expect(getSelection).toHaveBeenCalledTimes(selectionBefore + 2);
      expect(createAdapter).toHaveBeenCalledTimes(adapterBefore + 1);
      expect(respond).toHaveBeenCalledTimes(respondBefore + 1);
    },
  };
}

describe('specialist stage interruption during real RegistryRuntime admission', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: BASE_NOW });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe.each(['initial_selection', 'adapter_creation', 'final_selection'] as const)(
    'while waiting on %s',
    (waitPoint) => {
      function setupWait() {
        const h = createControlledHarness();
        const entered = createDeferred<AbortSignal>();
        const release = createDeferred<void>();

        if (waitPoint === 'initial_selection') {
          h.setSelectionHandler(async (callIndex, signal) => {
            if (callIndex === 1) {
              entered.resolve(signal);
              // Ignore signal to verify RegistryRuntime does not invoke after release.
              await release.promise;
            }
            return makeSelection();
          });
        } else if (waitPoint === 'adapter_creation') {
          h.setAdapterHandler(async (callIndex, signal) => {
            if (callIndex === 1) {
              entered.resolve(signal);
              await release.promise;
            }
            return new MockProviderAdapter({ respond: h.respond });
          });
        } else {
          h.setSelectionHandler(async (callIndex, signal) => {
            if (callIndex === 2) {
              entered.resolve(signal);
              await release.promise;
            }
            return makeSelection();
          });
        }

        return { h, entered, release };
      }

      it('returns cancelled on parent abort, prevents late invocation, and keeps runtime reusable', async () => {
        const { h, entered, release } = setupWait();
        const parent = new AbortController();
        const stagePromise = executeSpecialistStage(
          binding,
          request,
          makeStageDeps(h.runtime),
          parent.signal,
        );

        const waitSignal = await entered.promise;
        expect(waitSignal.aborted).toBe(false);

        let settled = false;
        void stagePromise.finally(() => {
          settled = true;
        });

        await vi.advanceTimersByTimeAsync(250);
        expect(settled).toBe(false);

        parent.abort(new Error('parent-cancelled'));
        await flushMicrotasks();

        expect(settled).toBe(true);
        expect(waitSignal.aborted).toBe(true);
        const result = await stagePromise;
        expect(result).toEqual({ status: 'cancelled', decision: 'incomplete' });
        expect('findings' in result).toBe(false);

        // Release the deferred dependency with valid data and drain all pending work.
        release.resolve();
        await flushMicrotasks();
        await vi.advanceTimersByTimeAsync(binding.timeoutMs);
        await flushMicrotasks();

        expect(h.respond).not.toHaveBeenCalled();
        if (waitPoint === 'initial_selection') {
          expect(h.createAdapter).not.toHaveBeenCalled();
          expect(h.getSelection).toHaveBeenCalledTimes(1);
        } else if (waitPoint === 'adapter_creation') {
          expect(h.createAdapter).toHaveBeenCalledTimes(1);
          expect(h.getSelection).toHaveBeenCalledTimes(1);
        } else {
          expect(h.createAdapter).toHaveBeenCalledTimes(1);
          expect(h.getSelection).toHaveBeenCalledTimes(2);
        }

        await h.expectSubsequentValidStage();
      });

      it('returns timed_out when stage deadline elapses, prevents late invocation, and keeps runtime reusable', async () => {
        const { h, entered, release } = setupWait();
        const stagePromise = executeSpecialistStage(binding, request, makeStageDeps(h.runtime));

        const waitSignal = await entered.promise;
        expect(waitSignal.aborted).toBe(false);

        let settled = false;
        void stagePromise.finally(() => {
          settled = true;
        });

        await vi.advanceTimersByTimeAsync(binding.timeoutMs - 1);
        expect(settled).toBe(false);
        expect(waitSignal.aborted).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toBe(true);
        expect(waitSignal.aborted).toBe(true);
        const result = await stagePromise;
        expect(result).toEqual({ status: 'timed_out', decision: 'incomplete' });
        expect('findings' in result).toBe(false);

        // Release the deferred dependency with valid data and drain all pending work.
        release.resolve();
        await flushMicrotasks();
        await vi.advanceTimersByTimeAsync(5000);
        await flushMicrotasks();

        expect(h.respond).not.toHaveBeenCalled();
        if (waitPoint === 'initial_selection') {
          expect(h.createAdapter).not.toHaveBeenCalled();
          expect(h.getSelection).toHaveBeenCalledTimes(1);
        } else if (waitPoint === 'adapter_creation') {
          expect(h.createAdapter).toHaveBeenCalledTimes(1);
          expect(h.getSelection).toHaveBeenCalledTimes(1);
        } else {
          expect(h.createAdapter).toHaveBeenCalledTimes(1);
          expect(h.getSelection).toHaveBeenCalledTimes(2);
        }

        await h.expectSubsequentValidStage();
      });
    },
  );

  it.each(['model', 'connection'] as const)(
    'prevents invocation when the final selection read after adapter construction has %s disabled',
    async (disabledTarget) => {
      const h = createControlledHarness();
      h.setSelectionHandler(async (callIndex) => {
        if (callIndex === 2) {
          return makeSelection(
            disabledTarget === 'model' ? { modelEnabled: false } : { connectionEnabled: false },
          );
        }
        return makeSelection();
      });

      const result = await executeSpecialistStage(binding, request, makeStageDeps(h.runtime));
      expect(result).toEqual({ status: 'failed', decision: 'incomplete' });
      expect('findings' in result).toBe(false);
      expect(h.phases).toEqual(['selection:1', 'adapter:1', 'selection:2']);
      expect(h.getSelection).toHaveBeenCalledTimes(2);
      expect(h.createAdapter).toHaveBeenCalledTimes(1);
      expect(h.respond).not.toHaveBeenCalled();

      await h.expectSubsequentValidStage();
    },
  );
});
