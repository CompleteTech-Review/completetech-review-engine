import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderResponse } from '@ctr/core';
import type { ValidatedAgentManifestRecord } from '@ctr/db';
import type { RegistryInvocation } from '../src/runtime.js';
import {
  executeSpecialistStage,
  type SpecialistStageDependencies,
  type TrustedSpecialistStageBinding,
} from '../src/specialist-stage.js';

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
  maxInputTokens: 1000,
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

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function validResponse(): ProviderResponse<{ findings: (typeof finding)[] }> {
  return {
    provider: 'mock',
    model: 'mock',
    text: '',
    output: { findings: [finding] },
    finishReason: 'stop',
    usage: { inputTokens: 75, outputTokens: 20 },
  };
}

function spyAbortSignal(signal: AbortSignal) {
  const added: Array<{ type: string; listener: EventListenerOrEventListenerObject }> = [];
  const removed: Array<{ type: string; listener: EventListenerOrEventListenerObject }> = [];
  const addSpy = vi.spyOn(signal, 'addEventListener').mockImplementation((...args) => {
    added.push({ type: args[0], listener: args[1] });
    return EventTarget.prototype.addEventListener.apply(signal, args);
  });
  const removeSpy = vi.spyOn(signal, 'removeEventListener').mockImplementation((...args) => {
    removed.push({ type: args[0], listener: args[1] });
    return EventTarget.prototype.removeEventListener.apply(signal, args);
  });
  return {
    expectReleased() {
      expect(addSpy).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
      const abortAdded = added.filter((entry) => entry.type === 'abort');
      const abortRemoved = removed.filter((entry) => entry.type === 'abort');
      expect(abortAdded).toHaveLength(1);
      expect(abortRemoved).toHaveLength(1);
      expect(abortRemoved[0]!.listener).toBe(abortAdded[0]!.listener);
      expect(removeSpy).toHaveBeenCalledTimes(1);
    },
  };
}

function expectNoFindings(result: Awaited<ReturnType<typeof executeSpecialistStage>>): void {
  expect('findings' in result).toBe(false);
}

function sharedPrefix(
  invocation: RegistryInvocation<unknown>,
): ReadonlyArray<{ role: string; content: string }> {
  return invocation.messages.slice(0, 2);
}

function createHarness() {
  const phases: string[] = [];
  const capturedInvocations: RegistryInvocation<unknown>[] = [];
  const readerStarted = createDeferred<{ signal: AbortSignal }>();
  const readerDeferred = createDeferred<{
    binding: typeof contextBinding;
    capture: typeof capture;
  }>();
  type Artifact = Awaited<ReturnType<SpecialistStageDependencies['repository']['getOrCreate']>>;
  const artifactDeferred = createDeferred<Artifact>();
  const preflightStarted = createDeferred<{
    signal: AbortSignal;
    invocation: RegistryInvocation<unknown>;
  }>();
  const preflightDeferred = createDeferred<number>();
  const control = {
    holdReader: false,
    holdArtifact: false,
    holdPreflight: false,
    preflightTokens: 80,
  };

  const reader = {
    read: vi.fn(
      (
        _request: { tenantId: string; runId: string; expectedHeadSha: string },
        signal?: AbortSignal,
      ): Promise<{ binding: typeof contextBinding; capture: typeof capture }> => {
        phases.push('reader');
        readerStarted.resolve({ signal: signal! });
        if (control.holdReader) return readerDeferred.promise;
        return Promise.resolve({ binding: contextBinding, capture });
      },
    ),
  };
  let createdArtifact: Artifact | undefined;
  const repository: SpecialistStageDependencies['repository'] = {
    getOrCreate: vi.fn(async (_key, create) => {
      phases.push('repository');
      const artifact = await create();
      createdArtifact = artifact;
      if (control.holdArtifact) return artifactDeferred.promise;
      return artifact;
    }),
  };
  const preflightInputTokens = vi.fn(
    (
      input: Readonly<{ invocation: RegistryInvocation<unknown> }>,
      signal: AbortSignal,
    ): Promise<number> => {
      phases.push('preflight');
      capturedInvocations.push(input.invocation);
      preflightStarted.resolve({ signal, invocation: input.invocation });
      if (control.holdPreflight) return preflightDeferred.promise;
      return Promise.resolve(control.preflightTokens);
    },
  );
  const invoke = vi.fn(
    async (
      _tenantId: string,
      _reference: TrustedSpecialistStageBinding['reference'],
      invocation: RegistryInvocation<{ findings: (typeof finding)[] }>,
    ): Promise<ProviderResponse<{ findings: (typeof finding)[] }>> => {
      phases.push('invoke');
      capturedInvocations.push(invocation);
      return validResponse();
    },
  );
  const deps = {
    reader,
    repository,
    preflightInputTokens,
    runtime: { invoke },
  } as unknown as SpecialistStageDependencies;

  return {
    control,
    deps,
    phases,
    capturedInvocations,
    reader,
    repository,
    preflightInputTokens,
    invoke,
    readerStarted,
    readerDeferred,
    artifactDeferred,
    getCreatedArtifact: () => createdArtifact!,
    preflightStarted,
    preflightDeferred,
  };
}

describe('specialist stage preflight monotonic clock deadlines', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('times out when capture read finishes exactly at the deadline before the timer runs', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const parent = new AbortController();
    const signalSpy = spyAbortSignal(parent.signal);
    const h = createHarness();
    h.control.holdReader = true;

    const stagePromise = executeSpecialistStage(binding, request, h.deps, parent.signal);
    const { signal: dependencySignal } = await h.readerStarted.promise;
    expect(h.phases).toEqual(['reader']);
    expect(dependencySignal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    // Reach the exact deadline on the monotonic clock without firing setTimeout.
    now = binding.timeoutMs;
    h.readerDeferred.resolve({ binding: contextBinding, capture });

    const result = await stagePromise;
    expect(result).toEqual({ status: 'timed_out', decision: 'incomplete' });
    expectNoFindings(result);
    expect(dependencySignal.aborted).toBe(true);
    // consumeSharedPrContext checks only signal.aborted (not performance.now()), so
    // repository.getOrCreate runs before executeSpecialistStage's active() check stops
    // preflightInputTokens and invoke.
    expect(h.phases).toEqual(['reader', 'repository']);
    expect(h.preflightInputTokens).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
    expect(parent.signal.aborted).toBe(false);
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    signalSpy.expectReleased();

    await vi.advanceTimersByTimeAsync(binding.timeoutMs);
    expect(await stagePromise).toEqual({ status: 'timed_out', decision: 'incomplete' });
    expect(h.preflightInputTokens).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out when artifact retrieval finishes exactly at the deadline before the timer runs', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const parent = new AbortController();
    const signalSpy = spyAbortSignal(parent.signal);
    const h = createHarness();
    h.control.holdArtifact = true;

    const stagePromise = executeSpecialistStage(binding, request, h.deps, parent.signal);
    const { signal: dependencySignal } = await h.readerStarted.promise;
    await flushMicrotasks();
    expect(h.phases).toEqual(['reader', 'repository']);
    expect(dependencySignal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    // Reach the exact deadline on the monotonic clock without firing setTimeout.
    now = binding.timeoutMs;
    h.artifactDeferred.resolve(h.getCreatedArtifact());

    const result = await stagePromise;
    expect(result).toEqual({ status: 'timed_out', decision: 'incomplete' });
    expectNoFindings(result);
    expect(dependencySignal.aborted).toBe(true);
    expect(h.phases).toEqual(['reader', 'repository']);
    expect(h.preflightInputTokens).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
    expect(parent.signal.aborted).toBe(false);
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    signalSpy.expectReleased();

    await vi.advanceTimersByTimeAsync(binding.timeoutMs);
    expect(await stagePromise).toEqual({ status: 'timed_out', decision: 'incomplete' });
    expect(h.preflightInputTokens).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out when token estimation finishes exactly at the deadline before the timer runs', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const parent = new AbortController();
    const signalSpy = spyAbortSignal(parent.signal);
    const h = createHarness();
    h.control.holdPreflight = true;

    const stagePromise = executeSpecialistStage(binding, request, h.deps, parent.signal);
    const { signal: dependencySignal } = await h.preflightStarted.promise;
    expect(h.phases).toEqual(['reader', 'repository', 'preflight']);
    expect(dependencySignal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    // Reach the exact deadline on the monotonic clock without firing setTimeout.
    now = binding.timeoutMs;
    h.preflightDeferred.resolve(80);

    const result = await stagePromise;
    expect(result).toEqual({ status: 'timed_out', decision: 'incomplete' });
    expectNoFindings(result);
    expect(dependencySignal.aborted).toBe(true);
    expect(h.phases).toEqual(['reader', 'repository', 'preflight']);
    expect(h.invoke).not.toHaveBeenCalled();
    expect(parent.signal.aborted).toBe(false);
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    signalSpy.expectReleased();

    await vi.advanceTimersByTimeAsync(binding.timeoutMs);
    expect(await stagePromise).toEqual({ status: 'timed_out', decision: 'incomplete' });
    expect(h.invoke).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps timeout classification when artifact retrieval or token estimation resolves late after timer expiry', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const parent = new AbortController();
    const signalSpy = spyAbortSignal(parent.signal);
    const h = createHarness();
    h.control.holdPreflight = true;

    const stagePromise = executeSpecialistStage(binding, request, h.deps, parent.signal);
    const { signal: dependencySignal } = await h.preflightStarted.promise;
    expect(h.phases).toEqual(['reader', 'repository', 'preflight']);

    await vi.advanceTimersByTimeAsync(binding.timeoutMs);
    const result = await stagePromise;
    expect(result).toEqual({ status: 'timed_out', decision: 'incomplete' });
    expectNoFindings(result);
    expect(dependencySignal.aborted).toBe(true);

    // Late valid estimate must not start invocation or alter timeout classification.
    h.preflightDeferred.resolve(80);
    await flushMicrotasks();
    expect(await stagePromise).toEqual({ status: 'timed_out', decision: 'incomplete' });
    expect(h.invoke).not.toHaveBeenCalled();
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    signalSpy.expectReleased();
  });

  it('cancels during token estimation on parent abort, ignores late estimate, and releases timer and listener', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const parent = new AbortController();
    const signalSpy = spyAbortSignal(parent.signal);
    const h = createHarness();
    h.control.holdPreflight = true;

    const stagePromise = executeSpecialistStage(binding, request, h.deps, parent.signal);
    const { signal: dependencySignal } = await h.preflightStarted.promise;
    expect(h.phases).toEqual(['reader', 'repository', 'preflight']);
    expect(dependencySignal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    const abortReasons: unknown[] = [];
    dependencySignal.addEventListener('abort', () => {
      abortReasons.push(dependencySignal.reason);
    });

    parent.abort(new Error('caller-sensitive-reason'));
    const result = await stagePromise;
    expect(result).toEqual({ status: 'cancelled', decision: 'incomplete' });
    expectNoFindings(result);
    expect(dependencySignal.aborted).toBe(true);
    expect(abortReasons).toHaveLength(1);
    expect(abortReasons[0]).toBeInstanceOf(Error);
    expect(String(abortReasons[0])).not.toContain('caller-sensitive-reason');

    h.preflightDeferred.resolve(80);
    await flushMicrotasks();
    expect(await stagePromise).toEqual({ status: 'cancelled', decision: 'incomplete' });
    expect(h.invoke).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(binding.timeoutMs);
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    signalSpy.expectReleased();
  });

  it('fails without invoking the provider when token estimation exceeds the manifest budget', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const parent = new AbortController();
    const signalSpy = spyAbortSignal(parent.signal);
    const h = createHarness();
    h.control.preflightTokens = manifest.document.budget.maxInputTokens + 1;

    const result = await executeSpecialistStage(binding, request, h.deps, parent.signal);
    expect(result).toEqual({ status: 'failed', decision: 'incomplete' });
    expectNoFindings(result);
    expect(h.phases).toEqual(['reader', 'repository', 'preflight']);
    expect(h.invoke).not.toHaveBeenCalled();
    expect(parent.signal.aborted).toBe(false);
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    signalSpy.expectReleased();
  });

  it('completes just inside the deadline with the exact same shared prefix as the rejected preflight cases', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const parent = new AbortController();
    const signalSpy = spyAbortSignal(parent.signal);

    // Capture the exact shared prefix produced by the timed-out estimation run.
    const timedOutHarness = createHarness();
    timedOutHarness.control.holdPreflight = true;
    const timedOutPromise = executeSpecialistStage(binding, request, timedOutHarness.deps);
    const { invocation: timedOutInvocation } = await timedOutHarness.preflightStarted.promise;
    now = binding.timeoutMs;
    timedOutHarness.preflightDeferred.resolve(80);
    expect(await timedOutPromise).toEqual({ status: 'timed_out', decision: 'incomplete' });
    expect(timedOutHarness.invoke).not.toHaveBeenCalled();

    // Reset the monotonic clock and complete 1 ms inside the deadline.
    now = 0;
    clearTimeoutSpy.mockClear();
    const h = createHarness();
    h.control.holdPreflight = true;

    const stagePromise = executeSpecialistStage(binding, request, h.deps, parent.signal);
    const { signal: dependencySignal, invocation: preflightInvocation } =
      await h.preflightStarted.promise;
    expect(h.phases).toEqual(['reader', 'repository', 'preflight']);
    expect(dependencySignal.aborted).toBe(false);

    now = binding.timeoutMs - 1;
    h.preflightDeferred.resolve(80);

    const result = await stagePromise;
    expect(result).toEqual({
      status: 'completed',
      findings: [finding],
      usage: { inputTokens: 75, outputTokens: 20 },
    });
    expect(h.phases).toEqual(['reader', 'repository', 'preflight', 'invoke']);
    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(sharedPrefix(preflightInvocation)).toEqual(sharedPrefix(timedOutInvocation));
    expect(sharedPrefix(h.capturedInvocations[1]!)).toEqual(sharedPrefix(timedOutInvocation));
    expect(sharedPrefix(preflightInvocation)[0]?.role).toBe('system');
    expect(
      sharedPrefix(preflightInvocation)[1]?.content.startsWith('ctr-shared-pr-context-v1\n'),
    ).toBe(true);
    expect(parent.signal.aborted).toBe(false);
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    signalSpy.expectReleased();

    await vi.advanceTimersByTimeAsync(binding.timeoutMs);
    expect(vi.getTimerCount()).toBe(0);
  });
});
