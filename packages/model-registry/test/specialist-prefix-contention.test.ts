import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { ValidatedAgentManifestRecord } from '@ctr/db';
import type {
  consumeSharedPrContext,
  SharedPrContextArtifactRepository,
  SharedPrContextRunBinding,
} from '@ctr/review';
import {
  executeSpecialistStage,
  type SpecialistStageDependencies,
  type TrustedSpecialistStageBinding,
} from '../src/specialist-stage.js';

type RequirementsLoader = NonNullable<Parameters<typeof consumeSharedPrContext>[4]>;
type SharedPrContextArtifact = Awaited<
  ReturnType<SharedPrContextArtifactRepository['getOrCreate']>
>;

const tenantId = '00000000-0000-0000-0000-000000000001';
const runId = '00000000-0000-0000-0000-000000000002';
const snapshotId = '00000000-0000-0000-0000-000000000003';
const repositoryId = '00000000-0000-0000-0000-000000000004';
const installationId = '00000000-0000-0000-0000-000000000005';
const modelId = '00000000-0000-0000-0000-000000000006';
const alphaAgentRunId = '00000000-0000-0000-0000-000000000011';
const betaAgentRunId = '00000000-0000-0000-0000-000000000012';
const alphaManifestId = '00000000-0000-0000-0000-000000000021';
const betaManifestId = '00000000-0000-0000-0000-000000000022';

const headA = 'a'.repeat(40);
const headB = 'b'.repeat(40);

const requirementItems = [
  { id: 'REQ-1', text: 'Create the shared context prefix atomically once per run.' },
  { id: 'REQ-2', text: 'Keep specialist instructions and budgets independent.' },
];
const sourceId = 'fixture-contention-requirements-v1';
const sourceDigest = createHash('sha256').update(JSON.stringify(requirementItems)).digest('hex');

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
  readonly reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeContext(headSha: string) {
  const binding: SharedPrContextRunBinding = {
    tenantId,
    runId,
    snapshotId,
    repositoryId,
    pullNumber: 42,
    headSha,
    app: 'review',
    installationId,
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
    pullNumber: 42,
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
  } = binding;
  const capture = {
    ...captureBinding,
    document,
    contentHash: createHash('sha256').update(document).digest('hex'),
  };
  return { binding, capture };
}

function makeCompleteRequirements(headSha: string, overrides: Record<string, unknown> = {}) {
  return {
    formatVersion: 1 as const,
    tenantId,
    runId,
    snapshotId,
    headSha,
    status: 'complete' as const,
    sourceId,
    sourceDigest,
    items: requirementItems,
    ...overrides,
  };
}

function makeManifest(
  id: string,
  key: string,
  scope: string,
  budgetOverrides: Partial<ValidatedAgentManifestRecord['document']['budget']> = {},
): ValidatedAgentManifestRecord {
  const document: ValidatedAgentManifestRecord['document'] = {
    schemaVersion: 1,
    key,
    name: `Synthetic ${key}`,
    version: '1.0.0',
    scope,
    disciplines: ['security'],
    applicability: { paths: ['**'], languages: [], changeSignals: [] },
    evidenceByTier: { '0': [], '1': [], '2': [] },
    rubricRef: { key: `${key}-rubric`, version: '1.0.0' },
    interviewRubricRef: null,
    severityMap: {},
    budgetWeight: 1,
    budget: {
      maxTurns: 1,
      maxInputTokens: 1000,
      maxOutputTokens: 1000,
      timeoutMs: 10000,
      ...budgetOverrides,
    },
    fusion: { eligible: false, attribution: 'per-agent' },
    defaultPreset: { key: 'test-preset', version: '1.0.0' },
    workflowRef: { key: 'test-workflow', version: '1.0.0' },
    outputs: ['findings'],
  };
  return {
    id,
    key: document.key,
    version: document.version,
    name: document.name,
    checksum: 'trusted',
    document,
  };
}

const alphaManifest = makeManifest(alphaManifestId, 'alpha-agent', 'Alpha security scope');
const betaManifest = makeManifest(betaManifestId, 'beta-agent', 'Beta reliability scope');

function makeBinding(
  manifest: ValidatedAgentManifestRecord,
  runAgentId: string,
  overrides: Partial<TrustedSpecialistStageBinding> = {},
): TrustedSpecialistStageBinding {
  return {
    tenantId,
    runId,
    runAgentId,
    headSha: headA,
    stage: 'review',
    manifest,
    contextPolicy: 'shared-prefix-only/v1',
    reference: { modelId, modelVersion: 1 },
    maxInputTokens: 120,
    maxOutputTokens: 40,
    timeoutMs: 5000,
    contextBudgetBytes: 100_000,
    ...overrides,
  };
}

function makeRequest(binding: TrustedSpecialistStageBinding) {
  return {
    tenantId: binding.tenantId,
    runId: binding.runId,
    runAgentId: binding.runAgentId,
    headSha: binding.headSha,
    stage: binding.stage,
  };
}

function makeFinding(agentId: string, headSha: string, suffix: string) {
  return {
    id: `${agentId}-${suffix}`,
    fingerprint: `${agentId}-fp-${suffix}`,
    agentId,
    title: `Synthetic ${agentId} finding`,
    body: `Observed issue for ${agentId}`,
    severity: 'low' as const,
    evidenceLevel: 'model_inferred' as const,
    confidence: 0.75,
    file: 'src/index.ts',
    status: 'open' as const,
    headSha,
  };
}

/**
 * Faithful atomic fake matching SharedPrContextArtifactRepository:
 * - Serializes creation per (tenantId, runId) with at most one creator in flight.
 * - Commits the immutable result before returning to the creator or any waiter.
 * - Leaves the key absent and retryable when create rejects.
 * - Lets a cancelled waiter reject without aborting the shared in-flight creator.
 */
function createAtomicRepository() {
  const committed = new Map<string, SharedPrContextArtifact>();
  const inFlight = new Map<string, Promise<SharedPrContextArtifact>>();
  let createCalls = 0;
  let activeCreates = 0;
  let maxConcurrentCreates = 0;
  let waiterJoins = 0;
  const waiterJoined = deferred<void>();

  const keyOf = (key: { tenantId: string; runId: string }) => `${key.tenantId}:${key.runId}`;

  const raceSignal = (
    promise: Promise<SharedPrContextArtifact>,
    signal?: AbortSignal,
  ): Promise<SharedPrContextArtifact> => {
    if (!signal) return promise;
    if (signal.aborted) {
      return Promise.reject(signal.reason ?? new Error('aborted'));
    }
    return new Promise<SharedPrContextArtifact>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new Error('aborted'));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  };

  const repository: SharedPrContextArtifactRepository = {
    getOrCreate: async (key, create, signal) => {
      if (signal?.aborted) {
        throw signal.reason ?? new Error('aborted');
      }
      const id = keyOf(key);
      const existing = committed.get(id);
      if (existing) {
        return existing;
      }

      let shared = inFlight.get(id);
      if (!shared) {
        createCalls += 1;
        activeCreates += 1;
        maxConcurrentCreates = Math.max(maxConcurrentCreates, activeCreates);
        shared = (async () => {
          try {
            const artifact = await create();
            const frozen = Object.freeze({ ...artifact });
            if (!committed.has(id)) {
              committed.set(id, frozen);
            }
            return committed.get(id)!;
          } finally {
            activeCreates -= 1;
            inFlight.delete(id);
          }
        })();
        inFlight.set(id, shared);
      } else {
        waiterJoins += 1;
        waiterJoined.resolve();
      }

      return raceSignal(shared, signal);
    },
  };

  return {
    repository,
    waiterJoined: waiterJoined.promise,
    get createCalls() {
      return createCalls;
    },
    get maxConcurrentCreates() {
      return maxConcurrentCreates;
    },
    get waiterJoins() {
      return waiterJoins;
    },
    inFlightCount: () => inFlight.size,
    committedCount: () => committed.size,
    getCommitted: (headTenantId = tenantId, headRunId = runId) =>
      committed.get(`${headTenantId}:${headRunId}`),
  };
}

describe('specialist stage shared-prefix contention', () => {
  it('shares one committed prefix byte for byte across overlapping agents with distinct instructions and independent budgets', async () => {
    const contextA = makeContext(headA);
    const repo = createAtomicRepository();
    const loaderStarted = deferred<void>();
    const releaseLoader = deferred<void>();

    const loader: RequirementsLoader = {
      load: vi.fn(async () => {
        loaderStarted.resolve();
        await releaseLoader.promise;
        return makeCompleteRequirements(headA);
      }),
    };

    const reader = {
      read: vi.fn(async () => contextA),
    };

    const alphaBinding = makeBinding(alphaManifest, alphaAgentRunId, {
      maxInputTokens: 120,
      maxOutputTokens: 40,
    });
    const betaBinding = makeBinding(betaManifest, betaAgentRunId, {
      maxInputTokens: 200,
      maxOutputTokens: 80,
    });

    const alphaFinding = makeFinding(alphaManifest.key, headA, '1');
    const betaFinding = makeFinding(betaManifest.key, headA, '1');

    const preflightByAgent = new Map<
      string,
      { tokens: number; maxOutputTokens: number | undefined }
    >();
    const invokeByAgent = new Map<
      string,
      { messages: ReadonlyArray<{ role: string; content: string }>; maxOutputTokens: number }
    >();

    const preflightInputTokens = vi.fn<SpecialistStageDependencies['preflightInputTokens']>(
      async ({ invocation }) => {
        const instruction = invocation.messages[2]!.content;
        if (instruction.includes(`Agent:${alphaManifest.key};`)) {
          preflightByAgent.set(alphaManifest.key, {
            tokens: 90,
            maxOutputTokens: invocation.maxOutputTokens,
          });
          return 90;
        }
        preflightByAgent.set(betaManifest.key, {
          tokens: 150,
          maxOutputTokens: invocation.maxOutputTokens,
        });
        return 150;
      },
    );

    const invoke = vi.fn(
      async (
        _tenantId: string,
        _reference: TrustedSpecialistStageBinding['reference'],
        invocation: {
          messages: ReadonlyArray<{ role: string; content: string }>;
          maxOutputTokens: number;
        },
      ) => {
        const instruction = invocation.messages[2]!.content;
        const isAlpha = instruction.includes(`Agent:${alphaManifest.key};`);
        invokeByAgent.set(isAlpha ? alphaManifest.key : betaManifest.key, {
          messages: invocation.messages,
          maxOutputTokens: invocation.maxOutputTokens,
        });
        return {
          provider: 'mock',
          model: 'mock',
          text: '',
          output: { findings: [isAlpha ? alphaFinding : betaFinding] },
          finishReason: 'stop' as const,
          usage: isAlpha
            ? { inputTokens: 85, outputTokens: 30 }
            : { inputTokens: 140, outputTokens: 60 },
        };
      },
    );

    const deps: SpecialistStageDependencies = {
      reader,
      repository: repo.repository,
      requirementsLoader: loader,
      preflightInputTokens,
      runtime: { invoke } as unknown as SpecialistStageDependencies['runtime'],
    };

    const alphaPromise = executeSpecialistStage(alphaBinding, makeRequest(alphaBinding), deps);
    await loaderStarted.promise;

    const betaPromise = executeSpecialistStage(betaBinding, makeRequest(betaBinding), deps);
    await repo.waiterJoined;

    // While creation is in flight, distinguish loader calls (1) from committed artifacts (0).
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(repo.createCalls).toBe(1);
    expect(repo.maxConcurrentCreates).toBe(1);
    expect(repo.waiterJoins).toBe(1);
    expect(repo.inFlightCount()).toBe(1);
    expect(repo.committedCount()).toBe(0);
    expect(preflightInputTokens).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();

    releaseLoader.resolve();
    const [alphaResult, betaResult] = await Promise.all([alphaPromise, betaPromise]);

    expect(alphaResult).toEqual({
      status: 'completed',
      findings: [alphaFinding],
      usage: { inputTokens: 85, outputTokens: 30 },
    });
    expect(betaResult).toEqual({
      status: 'completed',
      findings: [betaFinding],
      usage: { inputTokens: 140, outputTokens: 60 },
    });

    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(repo.createCalls).toBe(1);
    expect(repo.maxConcurrentCreates).toBe(1);
    expect(repo.inFlightCount()).toBe(0);
    expect(repo.committedCount()).toBe(1);

    const stored = repo.getCommitted()!;
    const expectedBytes = Buffer.from(stored.encodedContext, 'utf8');

    const alphaInvoke = invokeByAgent.get(alphaManifest.key)!;
    const betaInvoke = invokeByAgent.get(betaManifest.key)!;
    expect(Buffer.from(alphaInvoke.messages[1]!.content, 'utf8')).toEqual(expectedBytes);
    expect(Buffer.from(betaInvoke.messages[1]!.content, 'utf8')).toEqual(expectedBytes);
    expect(alphaInvoke.messages.slice(0, 2)).toEqual(betaInvoke.messages.slice(0, 2));

    for (const call of preflightInputTokens.mock.calls) {
      expect(Buffer.from(call[0].invocation.messages[1]!.content, 'utf8')).toEqual(expectedBytes);
      expect(call[0].invocation.messages.slice(0, 2)).toEqual(alphaInvoke.messages.slice(0, 2));
    }

    expect(createHash('sha256').update(expectedBytes).digest('hex')).toBe(stored.contextHash);
    expect(expectedBytes.byteLength).toBe(stored.byteLength);

    expect(alphaInvoke.messages[2]!.content).toBe(
      `Agent:${alphaManifest.key};Head:${headA};Scope:${alphaManifest.document.scope}`,
    );
    expect(betaInvoke.messages[2]!.content).toBe(
      `Agent:${betaManifest.key};Head:${headA};Scope:${betaManifest.document.scope}`,
    );

    expect(preflightByAgent.get(alphaManifest.key)).toEqual({ tokens: 90, maxOutputTokens: 40 });
    expect(preflightByAgent.get(betaManifest.key)).toEqual({ tokens: 150, maxOutputTokens: 80 });
    expect(alphaInvoke.maxOutputTokens).toBe(40);
    expect(betaInvoke.maxOutputTokens).toBe(80);
  });

  it('enforces independent budgets when one overlapping stage exceeds its own limit', async () => {
    const contextA = makeContext(headA);
    const repo = createAtomicRepository();
    const loaderStarted = deferred<void>();
    const releaseLoader = deferred<void>();

    const loader: RequirementsLoader = {
      load: vi.fn(async () => {
        loaderStarted.resolve();
        await releaseLoader.promise;
        return makeCompleteRequirements(headA);
      }),
    };

    const alphaBinding = makeBinding(alphaManifest, alphaAgentRunId, {
      maxInputTokens: 120,
      maxOutputTokens: 40,
    });
    const betaBinding = makeBinding(betaManifest, betaAgentRunId, {
      maxInputTokens: 200,
      maxOutputTokens: 80,
    });
    const betaFinding = makeFinding(betaManifest.key, headA, 'budget');

    const preflightInputTokens = vi.fn<SpecialistStageDependencies['preflightInputTokens']>(
      // 150 exceeds alpha's 120 budget, while remaining inside beta's 200 budget.
      async () => 150,
    );
    const invoke = vi.fn(async () => ({
      provider: 'mock',
      model: 'mock',
      text: '',
      output: { findings: [betaFinding] },
      finishReason: 'stop' as const,
      usage: { inputTokens: 140, outputTokens: 60 },
    }));

    const deps: SpecialistStageDependencies = {
      reader: { read: vi.fn(async () => contextA) },
      repository: repo.repository,
      requirementsLoader: loader,
      preflightInputTokens,
      runtime: { invoke } as unknown as SpecialistStageDependencies['runtime'],
    };

    const alphaPromise = executeSpecialistStage(alphaBinding, makeRequest(alphaBinding), deps);
    await loaderStarted.promise;
    const betaPromise = executeSpecialistStage(betaBinding, makeRequest(betaBinding), deps);
    await repo.waiterJoined;

    releaseLoader.resolve();
    const [alphaResult, betaResult] = await Promise.all([alphaPromise, betaPromise]);

    expect(alphaResult).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(betaResult).toEqual({
      status: 'completed',
      findings: [betaFinding],
      usage: { inputTokens: 140, outputTokens: 60 },
    });
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(repo.committedCount()).toBe(1);
    expect(preflightInputTokens).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('completes the surviving stage when a waiting stage is cancelled during creation', async () => {
    const contextA = makeContext(headA);
    const repo = createAtomicRepository();
    const loaderStarted = deferred<void>();
    const releaseLoader = deferred<void>();

    const loader: RequirementsLoader = {
      load: vi.fn(async () => {
        loaderStarted.resolve();
        await releaseLoader.promise;
        return makeCompleteRequirements(headA);
      }),
    };

    const alphaBinding = makeBinding(alphaManifest, alphaAgentRunId, {
      maxInputTokens: 120,
      maxOutputTokens: 40,
    });
    const betaBinding = makeBinding(betaManifest, betaAgentRunId, {
      maxInputTokens: 200,
      maxOutputTokens: 80,
    });
    const alphaFinding = makeFinding(alphaManifest.key, headA, 'surviving');

    const preflightInputTokens = vi.fn<SpecialistStageDependencies['preflightInputTokens']>(
      async () => 90,
    );
    const invoke = vi.fn(async () => ({
      provider: 'mock',
      model: 'mock',
      text: '',
      output: { findings: [alphaFinding] },
      finishReason: 'stop' as const,
      usage: { inputTokens: 80, outputTokens: 25 },
    }));

    const deps: SpecialistStageDependencies = {
      reader: { read: vi.fn(async () => contextA) },
      repository: repo.repository,
      requirementsLoader: loader,
      preflightInputTokens,
      runtime: { invoke } as unknown as SpecialistStageDependencies['runtime'],
    };

    const betaController = new AbortController();
    const alphaPromise = executeSpecialistStage(alphaBinding, makeRequest(alphaBinding), deps);
    await loaderStarted.promise;

    const betaPromise = executeSpecialistStage(
      betaBinding,
      makeRequest(betaBinding),
      deps,
      betaController.signal,
    );
    await repo.waiterJoined;

    betaController.abort(new Error('waiter cancelled'));
    const betaResult = await betaPromise;

    expect(betaResult).toEqual({ status: 'cancelled', decision: 'incomplete' });
    // Creator is still blocked, so no artifact is committed yet and no model was called.
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(repo.committedCount()).toBe(0);
    expect(repo.inFlightCount()).toBe(1);
    expect(preflightInputTokens).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();

    releaseLoader.resolve();
    const alphaResult = await alphaPromise;

    expect(alphaResult).toEqual({
      status: 'completed',
      findings: [alphaFinding],
      usage: { inputTokens: 80, outputTokens: 25 },
    });
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(repo.createCalls).toBe(1);
    expect(repo.committedCount()).toBe(1);
    expect(preflightInputTokens).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);

    const stored = repo.getCommitted()!;
    const invoked = invoke.mock.calls[0] as unknown as [
      string,
      TrustedSpecialistStageBinding['reference'],
      { messages: ReadonlyArray<{ role: string; content: string }> },
    ];
    expect(Buffer.from(invoked[2].messages[1]!.content, 'utf8')).toEqual(
      Buffer.from(stored.encodedContext, 'utf8'),
    );
  });

  it('rejects a different head attempting reuse both during creation and after commit without invoking a model', async () => {
    const contextA = makeContext(headA);
    const contextB = makeContext(headB);
    const repo = createAtomicRepository();
    const loaderStarted = deferred<void>();
    const releaseLoader = deferred<void>();

    const loader: RequirementsLoader = {
      load: vi.fn(async () => {
        loaderStarted.resolve();
        await releaseLoader.promise;
        return makeCompleteRequirements(headA);
      }),
    };

    const reader = {
      read: vi.fn(async ({ expectedHeadSha }: { expectedHeadSha: string }) =>
        expectedHeadSha === headA ? contextA : contextB,
      ),
    };

    const alphaBinding = makeBinding(alphaManifest, alphaAgentRunId, { headSha: headA });
    const otherHeadBinding = makeBinding(betaManifest, betaAgentRunId, { headSha: headB });
    const alphaFinding = makeFinding(alphaManifest.key, headA, 'headA');

    const preflightInputTokens = vi.fn<SpecialistStageDependencies['preflightInputTokens']>(
      async () => 90,
    );
    const invoke = vi.fn(async () => ({
      provider: 'mock',
      model: 'mock',
      text: '',
      output: { findings: [alphaFinding] },
      finishReason: 'stop' as const,
      usage: { inputTokens: 80, outputTokens: 20 },
    }));

    const deps: SpecialistStageDependencies = {
      reader,
      repository: repo.repository,
      requirementsLoader: loader,
      preflightInputTokens,
      runtime: { invoke } as unknown as SpecialistStageDependencies['runtime'],
    };

    const alphaPromise = executeSpecialistStage(alphaBinding, makeRequest(alphaBinding), deps);
    await loaderStarted.promise;

    const wrongHeadPromise = executeSpecialistStage(
      otherHeadBinding,
      makeRequest(otherHeadBinding),
      deps,
    );
    await repo.waiterJoined;

    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(repo.createCalls).toBe(1);
    expect(repo.committedCount()).toBe(0);

    releaseLoader.resolve();
    const [alphaResult, wrongHeadResult] = await Promise.all([alphaPromise, wrongHeadPromise]);

    expect(alphaResult).toEqual({
      status: 'completed',
      findings: [alphaFinding],
      usage: { inputTokens: 80, outputTokens: 20 },
    });
    expect(wrongHeadResult).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(repo.committedCount()).toBe(1);
    expect(preflightInputTokens).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);

    // Repeating with the different head after commit also fails without reloading or invoking.
    const postCommitWrongHead = await executeSpecialistStage(
      otherHeadBinding,
      makeRequest(otherHeadBinding),
      deps,
    );
    expect(postCommitWrongHead).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(repo.committedCount()).toBe(1);
    expect(preflightInputTokens).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('never invokes a model for invalid bindings and keeps loader calls distinct from committed artifacts', async () => {
    const contextA = makeContext(headA);
    const repo = createAtomicRepository();
    const alphaBinding = makeBinding(alphaManifest, alphaAgentRunId, { headSha: headA });

    const preflightInputTokens = vi.fn<SpecialistStageDependencies['preflightInputTokens']>(
      async () => 90,
    );
    const invoke = vi.fn(async () => ({
      provider: 'mock',
      model: 'mock',
      text: '',
      output: { findings: [makeFinding(alphaManifest.key, headA, 'recovered')] },
      finishReason: 'stop' as const,
      usage: { inputTokens: 80, outputTokens: 20 },
    }));

    const reader = {
      read: vi.fn(async () => contextA),
    };
    const staleLoader: RequirementsLoader = {
      load: vi.fn(async () => makeCompleteRequirements(headA, { headSha: headB })),
    };
    const baseDeps: SpecialistStageDependencies = {
      reader,
      repository: repo.repository,
      requirementsLoader: staleLoader,
      preflightInputTokens,
      runtime: { invoke } as unknown as SpecialistStageDependencies['runtime'],
    };

    // 1. Mismatched request binding fails before reader or loader.
    const mismatched = await executeSpecialistStage(
      alphaBinding,
      { ...makeRequest(alphaBinding), headSha: headB },
      baseDeps,
    );
    expect(mismatched).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(reader.read).not.toHaveBeenCalled();
    expect(staleLoader.load).not.toHaveBeenCalled();
    expect(repo.committedCount()).toBe(0);
    expect(preflightInputTokens).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();

    // 2. Stale capture reader binding fails before loader.
    reader.read.mockResolvedValueOnce(makeContext(headB));
    const staleReader = await executeSpecialistStage(
      alphaBinding,
      makeRequest(alphaBinding),
      baseDeps,
    );
    expect(staleReader).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(reader.read).toHaveBeenCalledTimes(1);
    expect(staleLoader.load).not.toHaveBeenCalled();
    expect(repo.committedCount()).toBe(0);
    expect(preflightInputTokens).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();

    // 3. Stale loader binding increments loader calls without committing an artifact.
    const staleLoad = await executeSpecialistStage(
      alphaBinding,
      makeRequest(alphaBinding),
      baseDeps,
    );
    expect(staleLoad).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(staleLoader.load).toHaveBeenCalledTimes(1);
    expect(repo.createCalls).toBe(1);
    expect(repo.committedCount()).toBe(0);
    expect(preflightInputTokens).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();

    // 4. Subsequent valid attempt retries creation, commits once, and completes.
    const validLoader: RequirementsLoader = {
      load: vi.fn(async () => makeCompleteRequirements(headA)),
    };
    const recovered = await executeSpecialistStage(alphaBinding, makeRequest(alphaBinding), {
      ...baseDeps,
      requirementsLoader: validLoader,
    });
    expect(recovered).toMatchObject({ status: 'completed' });
    expect(validLoader.load).toHaveBeenCalledTimes(1);
    expect(repo.createCalls).toBe(2);
    expect(repo.committedCount()).toBe(1);
    expect(preflightInputTokens).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('prevents late or cross-agent results from being attributed to the other stage', async () => {
    const contextA = makeContext(headA);
    const repo = createAtomicRepository();
    const alphaInvokeStarted = deferred<void>();
    const betaInvokeStarted = deferred<void>();
    const releaseAlphaInvoke = deferred<void>();
    const releaseBetaInvoke = deferred<void>();

    const loader: RequirementsLoader = {
      load: vi.fn(async () => makeCompleteRequirements(headA)),
    };

    const alphaBinding = makeBinding(alphaManifest, alphaAgentRunId);
    const betaBinding = makeBinding(betaManifest, betaAgentRunId);
    const alphaFinding = makeFinding(alphaManifest.key, headA, 'alpha-only');
    const forgedBetaLateFinding = makeFinding(alphaManifest.key, headA, 'late-from-beta');

    const invoke = vi.fn(
      async (
        _tenantId: string,
        _reference: TrustedSpecialistStageBinding['reference'],
        invocation: { messages: ReadonlyArray<{ role: string; content: string }> },
      ) => {
        const isAlpha = invocation.messages[2]!.content.includes(`Agent:${alphaManifest.key};`);
        if (isAlpha) {
          alphaInvokeStarted.resolve();
          await releaseAlphaInvoke.promise;
          return {
            provider: 'mock',
            model: 'mock',
            text: '',
            output: { findings: [alphaFinding] },
            finishReason: 'stop' as const,
            usage: { inputTokens: 70, outputTokens: 20 },
          };
        }
        betaInvokeStarted.resolve();
        await releaseBetaInvoke.promise;
        return {
          provider: 'mock',
          model: 'mock',
          text: '',
          output: { findings: [forgedBetaLateFinding] },
          finishReason: 'stop' as const,
          usage: { inputTokens: 90, outputTokens: 30 },
        };
      },
    );

    const deps: SpecialistStageDependencies = {
      reader: { read: vi.fn(async () => contextA) },
      repository: repo.repository,
      requirementsLoader: loader,
      preflightInputTokens: vi.fn(async () => 100),
      runtime: { invoke } as unknown as SpecialistStageDependencies['runtime'],
    };

    const betaController = new AbortController();
    const alphaPromise = executeSpecialistStage(alphaBinding, makeRequest(alphaBinding), deps);
    const betaPromise = executeSpecialistStage(
      betaBinding,
      makeRequest(betaBinding),
      deps,
      betaController.signal,
    );

    await Promise.all([alphaInvokeStarted.promise, betaInvokeStarted.promise]);
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(repo.committedCount()).toBe(1);

    betaController.abort(new Error('beta cancelled'));
    const betaResult = await betaPromise;
    expect(betaResult).toEqual({ status: 'cancelled', decision: 'incomplete' });

    releaseAlphaInvoke.resolve();
    const alphaResult = await alphaPromise;
    expect(alphaResult).toEqual({
      status: 'completed',
      findings: [alphaFinding],
      usage: { inputTokens: 70, outputTokens: 20 },
    });

    // Late resolution of beta's dangling invocation cannot alter either result.
    releaseBetaInvoke.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(alphaResult).toEqual({
      status: 'completed',
      findings: [alphaFinding],
      usage: { inputTokens: 70, outputTokens: 20 },
    });
    expect(betaResult).toEqual({ status: 'cancelled', decision: 'incomplete' });

    // Even without cancellation, a response carrying the other agent's ID is rejected.
    invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'mock',
      text: '',
      output: { findings: [makeFinding(alphaManifest.key, headA, 'cross-attributed')] },
      finishReason: 'stop',
      usage: { inputTokens: 70, outputTokens: 20 },
    });
    const crossAttributed = await executeSpecialistStage(
      betaBinding,
      makeRequest(betaBinding),
      deps,
    );
    expect(crossAttributed).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(repo.committedCount()).toBe(1);
  });
});
