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

async function flushMicrotasks(turns = 6): Promise<void> {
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
    added,
    removed,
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

function createHarness<T = { findings: (typeof finding)[] }>() {
  const phases: string[] = [];
  const invokeStarted = createDeferred<AbortSignal>();
  const invokeDeferred = createDeferred<ProviderResponse<T>>();
  const reader = {
    read: vi.fn(async () => {
      phases.push('context');
      return { binding: contextBinding, capture };
    }),
  };
  const repository: SpecialistStageDependencies['repository'] = {
    getOrCreate: async (_key, create) => create(),
  };
  const preflightInputTokens = vi.fn(async () => {
    phases.push('preflight');
    return 80;
  });
  const invoke = vi.fn(
    (
      _tenantId: string,
      _reference: TrustedSpecialistStageBinding['reference'],
      _invocation: RegistryInvocation<T>,
      signal: AbortSignal,
    ): Promise<ProviderResponse<T>> => {
      phases.push('invoke');
      invokeStarted.resolve(signal);
      // Intentionally ignore `signal` so tests prove settlement does not depend on compliance.
      return invokeDeferred.promise;
    },
  );
  const deps = {
    reader,
    repository,
    preflightInputTokens,
    runtime: { invoke },
  } as unknown as SpecialistStageDependencies;
  return { deps, phases, reader, preflightInputTokens, invoke, invokeStarted, invokeDeferred };
}

describe('specialist stage in-flight response deadlines', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('times out an in-flight invocation that ignores cancellation and rejects late valid findings', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const parent = new AbortController();
    const signalSpy = spyAbortSignal(parent.signal);
    const h = createHarness();
    const stagePromise = executeSpecialistStage(binding, request, h.deps, parent.signal);

    const dependencySignal = await h.invokeStarted.promise;
    expect(h.phases).toEqual(['context', 'preflight', 'invoke']);
    expect(dependencySignal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    const dependencyAbortEvents: unknown[] = [];
    dependencySignal.addEventListener('abort', () => {
      dependencyAbortEvents.push(dependencySignal.reason);
    });

    let settled = false;
    void stagePromise.finally(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(binding.timeoutMs - 1);
    expect(settled).toBe(false);
    expect(dependencySignal.aborted).toBe(false);
    expect(dependencyAbortEvents).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(dependencySignal.aborted).toBe(true);
    expect(dependencyAbortEvents).toHaveLength(1);
    expect(dependencyAbortEvents[0]).toBeInstanceOf(Error);
    expect(await stagePromise).toEqual({
      status: 'timed_out',
      decision: 'incomplete',
    });

    // Late valid response after timeout must be ignored and must not alter the outcome.
    h.invokeDeferred.resolve(validResponse());
    await flushMicrotasks();
    expect(await stagePromise).toEqual({
      status: 'timed_out',
      decision: 'incomplete',
    });

    expect(parent.signal.aborted).toBe(false);
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    signalSpy.expectReleased();
  });

  it('cancels an in-flight invocation from the parent, ignores late valid findings, and releases timer and listener', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const parent = new AbortController();
    const signalSpy = spyAbortSignal(parent.signal);
    const h = createHarness();
    const stagePromise = executeSpecialistStage(binding, request, h.deps, parent.signal);

    const dependencySignal = await h.invokeStarted.promise;
    expect(h.phases).toEqual(['context', 'preflight', 'invoke']);
    expect(dependencySignal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    const dependencyAbortReasons: unknown[] = [];
    dependencySignal.addEventListener('abort', () => {
      dependencyAbortReasons.push(dependencySignal.reason);
    });

    let settled = false;
    void stagePromise.finally(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(250);
    expect(settled).toBe(false);

    parent.abort(new Error('caller-sensitive-reason'));
    await flushMicrotasks();

    expect(settled).toBe(true);
    expect(dependencySignal.aborted).toBe(true);
    expect(dependencyAbortReasons).toHaveLength(1);
    expect(dependencyAbortReasons[0]).toBeInstanceOf(Error);
    expect(String(dependencyAbortReasons[0])).not.toContain('caller-sensitive-reason');

    const result = await stagePromise;
    expect(result).toEqual({
      status: 'cancelled',
      decision: 'incomplete',
    });

    // Late valid findings after parent cancellation must not be accepted.
    h.invokeDeferred.resolve(validResponse());
    await flushMicrotasks();
    expect(await stagePromise).toEqual({
      status: 'cancelled',
      decision: 'incomplete',
    });

    // Advancing past the original deadline must not trigger any lingering timer work.
    await vi.advanceTimersByTimeAsync(binding.timeoutMs);
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    signalSpy.expectReleased();
  });

  it('preserves timeout and cancellation classification when a late invocation rejects', async () => {
    const hTimeout = createHarness();
    const timedOutStage = executeSpecialistStage(binding, request, hTimeout.deps);
    await hTimeout.invokeStarted.promise;
    await vi.advanceTimersByTimeAsync(binding.timeoutMs);
    expect(await timedOutStage).toEqual({ status: 'timed_out', decision: 'incomplete' });
    hTimeout.invokeDeferred.reject(new Error('late transport failure'));
    await flushMicrotasks();
    expect(await timedOutStage).toEqual({ status: 'timed_out', decision: 'incomplete' });

    const parent = new AbortController();
    const hCancel = createHarness();
    const cancelledStage = executeSpecialistStage(binding, request, hCancel.deps, parent.signal);
    await hCancel.invokeStarted.promise;
    parent.abort();
    expect(await cancelledStage).toEqual({ status: 'cancelled', decision: 'incomplete' });
    hCancel.invokeDeferred.reject(new Error('late transport failure'));
    await flushMicrotasks();
    expect(await cancelledStage).toEqual({ status: 'cancelled', decision: 'incomplete' });
  });

  it('rejects valid findings when the monotonic clock reaches the deadline before the timer callback fires', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const parent = new AbortController();
    const signalSpy = spyAbortSignal(parent.signal);
    const h = createHarness();

    const stagePromise = executeSpecialistStage(binding, request, h.deps, parent.signal);
    const dependencySignal = await h.invokeStarted.promise;
    expect(h.phases).toEqual(['context', 'preflight', 'invoke']);
    expect(dependencySignal.aborted).toBe(false);

    // Advance only the monotonic clock to the exact deadline without firing setTimeout.
    now = binding.timeoutMs;
    h.invokeDeferred.resolve(validResponse());

    expect(await stagePromise).toEqual({
      status: 'timed_out',
      decision: 'incomplete',
    });
    expect(dependencySignal.aborted).toBe(true);
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    signalSpy.expectReleased();
  });

  it('completes when valid findings arrive just inside the deadline and releases timer and listener', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const parent = new AbortController();
    const signalSpy = spyAbortSignal(parent.signal);
    const h = createHarness();

    const stagePromise = executeSpecialistStage(binding, request, h.deps, parent.signal);
    const dependencySignal = await h.invokeStarted.promise;
    expect(h.phases).toEqual(['context', 'preflight', 'invoke']);

    await vi.advanceTimersByTimeAsync(binding.timeoutMs - 1);
    expect(dependencySignal.aborted).toBe(false);

    h.invokeDeferred.resolve(validResponse());
    const result = await stagePromise;

    expect(result).toEqual({
      status: 'completed',
      findings: [finding],
      usage: { inputTokens: 75, outputTokens: 20 },
    });
    expect(parent.signal.aborted).toBe(false);
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    signalSpy.expectReleased();

    await vi.advanceTimersByTimeAsync(binding.timeoutMs);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('classifies an in-flight invocation rejection as failed even for misleading error strings and releases resources', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const parent = new AbortController();
    const signalSpy = spyAbortSignal(parent.signal);
    const h = createHarness();

    const stagePromise = executeSpecialistStage(binding, request, h.deps, parent.signal);
    await h.invokeStarted.promise;
    expect(h.phases).toEqual(['context', 'preflight', 'invoke']);

    h.invokeDeferred.reject('timed_out');
    expect(await stagePromise).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    signalSpy.expectReleased();
  });
});
