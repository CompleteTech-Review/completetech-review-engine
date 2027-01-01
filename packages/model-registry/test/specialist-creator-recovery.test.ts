import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { ValidatedAgentManifestRecord } from '@ctr/db';
import type { consumeSharedPrContext, SharedPrContextArtifactRepository } from '@ctr/review';
import {
  executeSpecialistStage,
  type SpecialistStageDependencies,
  type TrustedSpecialistStageBinding,
} from '../src/specialist-stage.js';

type RequirementsLoader = NonNullable<Parameters<typeof consumeSharedPrContext>[4]>;
type Artifact = Awaited<ReturnType<SharedPrContextArtifactRepository['getOrCreate']>>;

const tenantId = '00000000-0000-0000-0000-000000000001';
const runId = '00000000-0000-0000-0000-000000000002';
const snapshotId = '00000000-0000-0000-0000-000000000003';
const repositoryId = '00000000-0000-0000-0000-000000000004';
const installationId = '00000000-0000-0000-0000-000000000005';
const modelId = '00000000-0000-0000-0000-000000000006';
const headSha = 'a'.repeat(40);

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>['resolve'];
  let reject!: Deferred<T>['reject'];
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeContext() {
  const binding = {
    tenantId,
    runId,
    snapshotId,
    repositoryId,
    pullNumber: 42,
    headSha,
    app: 'review' as const,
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
    ...capture
  } = binding;
  return {
    binding,
    capture: {
      ...capture,
      document,
      contentHash: createHash('sha256').update(document).digest('hex'),
    },
  };
}

function makeManifest(key: string): ValidatedAgentManifestRecord {
  const document: ValidatedAgentManifestRecord['document'] = {
    schemaVersion: 1,
    key,
    name: `Synthetic ${key}`,
    version: '1.0.0',
    scope: `${key} scope`,
    disciplines: ['security'],
    applicability: { paths: ['**'], languages: [], changeSignals: [] },
    evidenceByTier: { '0': [], '1': [], '2': [] },
    rubricRef: { key: `${key}-rubric`, version: '1.0.0' },
    interviewRubricRef: null,
    severityMap: {},
    budgetWeight: 1,
    budget: { maxTurns: 1, maxInputTokens: 1000, maxOutputTokens: 1000, timeoutMs: 10000 },
    fusion: { eligible: false, attribution: 'per-agent' },
    defaultPreset: { key: 'test-preset', version: '1.0.0' },
    workflowRef: { key: 'test-workflow', version: '1.0.0' },
    outputs: ['findings'],
  };
  return {
    id: tenantId,
    key,
    version: document.version,
    name: document.name,
    checksum: 'trusted',
    document,
  };
}

function makeBinding(
  manifest: ValidatedAgentManifestRecord,
  runAgentId: string,
  budgets: { input: number; output: number },
): TrustedSpecialistStageBinding {
  return {
    tenantId,
    runId,
    runAgentId,
    headSha,
    stage: 'review',
    manifest,
    contextPolicy: 'shared-prefix-only/v1',
    reference: { modelId, modelVersion: 1 },
    maxInputTokens: budgets.input,
    maxOutputTokens: budgets.output,
    timeoutMs: 5000,
    contextBudgetBytes: 100_000,
  };
}

function request(binding: TrustedSpecialistStageBinding) {
  return {
    tenantId: binding.tenantId,
    runId: binding.runId,
    runAgentId: binding.runAgentId,
    headSha: binding.headSha,
    stage: binding.stage,
  };
}

function finding(agentId: string) {
  return {
    id: `${agentId}-finding`,
    fingerprint: `${agentId}-fingerprint`,
    agentId,
    title: `Finding for ${agentId}`,
    body: 'Synthetic finding',
    severity: 'low' as const,
    evidenceLevel: 'model_inferred' as const,
    confidence: 0.75,
    file: 'src/index.ts',
    status: 'open' as const,
    headSha,
  };
}

/** In-memory implementation of the documented single-flight/commit/retry contract. */
function createAtomicRepository() {
  const committed = new Map<string, Artifact>();
  const inFlight = new Map<string, Promise<Artifact>>();
  const waiterJoined = deferred<void>();
  let createCalls = 0;
  let waiterJoins = 0;

  const repository: SharedPrContextArtifactRepository = {
    getOrCreate: async (key, create, signal) => {
      signal?.throwIfAborted();
      const id = `${key.tenantId}:${key.runId}`;
      const existing = committed.get(id);
      if (existing) return existing;
      let shared = inFlight.get(id);
      if (!shared) {
        createCalls += 1;
        const pending = (async () => {
          try {
            const result = Object.freeze({ ...(await create()) });
            committed.set(id, result);
            return result;
          } finally {
            inFlight.delete(id);
          }
        })();
        inFlight.set(id, pending);
        shared = pending;
      } else {
        waiterJoins += 1;
        waiterJoined.resolve();
      }

      if (!signal) return shared;
      if (signal.aborted) throw signal.reason;
      return new Promise<Artifact>((resolve, reject) => {
        const abort = () => reject(signal.reason ?? new Error('aborted'));
        signal.addEventListener('abort', abort, { once: true });
        shared!.then(
          (value) => {
            signal.removeEventListener('abort', abort);
            resolve(value);
          },
          (error: unknown) => {
            signal.removeEventListener('abort', abort);
            reject(error);
          },
        );
      });
    },
  };
  return {
    repository,
    waiterJoined: waiterJoined.promise,
    createCalls: () => createCalls,
    waiterJoins: () => waiterJoins,
    committed: () => [...committed.values()],
    inFlightCount: () => inFlight.size,
  };
}

function makeDeps(
  loader: RequirementsLoader,
  repo: ReturnType<typeof createAtomicRepository>,
  preflightInputTokens: SpecialistStageDependencies['preflightInputTokens'],
  invoke: unknown,
): SpecialistStageDependencies {
  const context = makeContext();
  return {
    reader: { read: vi.fn(async () => context) },
    repository: repo.repository,
    requirementsLoader: loader,
    preflightInputTokens,
    runtime: { invoke } as unknown as SpecialistStageDependencies['runtime'],
  };
}

describe('specialist creator recovery', () => {
  it('leaves an aborted creator incomplete, fails its waiter, then retries and reuses one committed prefix', async () => {
    const repo = createAtomicRepository();
    const loadStarted = deferred<void>();
    const releaseLoad = deferred<void>();
    const requirements = {
      formatVersion: 1,
      tenantId,
      runId,
      snapshotId,
      headSha,
      status: 'complete',
      sourceId: 'creator-recovery-fixture',
      sourceDigest: createHash('sha256').update('requirements').digest('hex'),
      items: [{ id: 'REQ-1', text: 'Retain retryable artifact creation.' }],
    };
    const load = vi.fn(async () => {
      if (load.mock.calls.length === 1) {
        loadStarted.resolve();
        await releaseLoad.promise;
      }
      return requirements;
    });
    const loader: RequirementsLoader = { load };
    const alpha = makeBinding(makeManifest('alpha-agent'), '00000000-0000-0000-0000-000000000011', {
      input: 120,
      output: 40,
    });
    const beta = makeBinding(makeManifest('beta-agent'), '00000000-0000-0000-0000-000000000012', {
      input: 200,
      output: 80,
    });
    const alphaFinding = finding(alpha.manifest.key);
    const betaFinding = finding(beta.manifest.key);
    const preflight = vi.fn<SpecialistStageDependencies['preflightInputTokens']>(
      async ({ invocation }) => (invocation.maxOutputTokens === 40 ? 90 : 150),
    );
    const invoke = vi.fn(
      async (
        _tenant: string,
        _reference: TrustedSpecialistStageBinding['reference'],
        invocation: {
          messages: ReadonlyArray<{ role: string; content: string }>;
          maxOutputTokens: number;
        },
      ) => {
        const isAlpha = invocation.messages[2]!.content.includes('Agent:alpha-agent;');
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
    const deps = makeDeps(loader, repo, preflight, invoke);
    const creatorController = new AbortController();
    const creator = executeSpecialistStage(alpha, request(alpha), deps, creatorController.signal);
    await loadStarted.promise;
    const waiter = executeSpecialistStage(beta, request(beta), deps);
    await repo.waiterJoined;

    creatorController.abort(new Error('creator cancelled'));
    expect(await creator).toEqual({ status: 'cancelled', decision: 'incomplete' });
    expect(repo.committed()).toHaveLength(0);
    expect(preflight).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();

    releaseLoad.resolve();
    expect(await waiter).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(repo.inFlightCount()).toBe(0);
    expect(repo.committed()).toHaveLength(0);
    expect(preflight).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();

    // Retry the exact binding that waited on the failed creation.
    const betaResult = await executeSpecialistStage(beta, request(beta), deps);
    expect(betaResult).toEqual({
      status: 'completed',
      findings: [betaFinding],
      usage: { inputTokens: 140, outputTokens: 60 },
    });
    const alphaResult = await executeSpecialistStage(alpha, request(alpha), deps);
    expect(alphaResult).toEqual({
      status: 'completed',
      findings: [alphaFinding],
      usage: { inputTokens: 85, outputTokens: 30 },
    });

    expect(repo.createCalls()).toBe(2);
    expect(repo.waiterJoins()).toBe(1);
    expect(repo.inFlightCount()).toBe(0);
    expect(repo.committed()).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(2);
    expect(preflight).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenCalledTimes(2);
    const encoded = repo.committed()[0]!.encodedContext;
    const firstMessages = invoke.mock.calls[0]![2].messages;
    const secondMessages = invoke.mock.calls[1]![2].messages;
    expect(Buffer.from(firstMessages[1]!.content, 'utf8')).toEqual(Buffer.from(encoded, 'utf8'));
    expect(Buffer.from(secondMessages[1]!.content, 'utf8')).toEqual(Buffer.from(encoded, 'utf8'));
    expect(firstMessages.slice(0, 2)).toEqual(secondMessages.slice(0, 2));
    expect(preflight.mock.calls.map(([call]) => call.invocation.maxOutputTokens).sort()).toEqual([
      40, 80,
    ]);
  });

  it('cleans up after a rejected source load and retries without leaving a pending entry', async () => {
    const repo = createAtomicRepository();
    const load = vi.fn(async () => {
      if (load.mock.calls.length === 1) throw new Error('source unavailable');
      return {
        formatVersion: 1,
        tenantId,
        runId,
        snapshotId,
        headSha,
        status: 'complete',
        sourceId: 'rejected-source-recovery-fixture',
        sourceDigest: createHash('sha256').update('requirements').digest('hex'),
        items: [{ id: 'REQ-1', text: 'A later source read can complete.' }],
      };
    });
    const loader: RequirementsLoader = { load };
    const beta = makeBinding(makeManifest('beta-agent'), '00000000-0000-0000-0000-000000000012', {
      input: 200,
      output: 80,
    });
    const preflight = vi.fn<SpecialistStageDependencies['preflightInputTokens']>(async () => 150);
    const invoke = vi.fn(async () => ({
      provider: 'mock',
      model: 'mock',
      text: '',
      output: { findings: [finding(beta.manifest.key)] },
      finishReason: 'stop' as const,
      usage: { inputTokens: 140, outputTokens: 60 },
    }));
    const deps = makeDeps(loader, repo, preflight, invoke);

    expect(await executeSpecialistStage(beta, request(beta), deps)).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });
    expect(repo.committed()).toHaveLength(0);
    expect(repo.inFlightCount()).toBe(0);
    expect(preflight).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();

    expect(await executeSpecialistStage(beta, request(beta), deps)).toMatchObject({
      status: 'completed',
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(repo.createCalls()).toBe(2);
    expect(repo.committed()).toHaveLength(1);
    expect(repo.inFlightCount()).toBe(0);
    expect(preflight).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
