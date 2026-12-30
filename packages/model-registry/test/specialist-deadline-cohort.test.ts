import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  deriveWorkflowState,
  mapWorkflowStateToCheck,
  type Finding,
  type ProviderResponse,
  type SpecialistResultInput,
} from '@ctr/core';
import type { ValidatedAgentManifestRecord } from '@ctr/db';
import type { SharedPrContextArtifactRepository } from '@ctr/review';
import type { RegistryInvocation } from '../src/runtime.js';
import {
  executeSpecialistStage,
  type SpecialistStageDependencies,
  type SpecialistStageResult,
  type TrustedSpecialistStageBinding,
} from '../src/specialist-stage.js';

type SharedPrContextArtifact = Awaited<
  ReturnType<Parameters<SharedPrContextArtifactRepository['getOrCreate']>[1]>
>;

const tenantId = '00000000-0000-0000-0000-000000000001';
const runId = '00000000-0000-0000-0000-000000000002';
const snapshotId = '00000000-0000-0000-0000-000000000003';
const repositoryId = '00000000-0000-0000-0000-000000000004';
const installationId = '00000000-0000-0000-0000-000000000005';
const modelId = '00000000-0000-0000-0000-000000000006';
const headSha = 'a'.repeat(40);

const contextBinding = {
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

const captureDocument = JSON.stringify({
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
  githubInstallationId: _githubInstallationId,
  githubRepositoryId: _githubRepositoryId,
  owner: _owner,
  repo: _repo,
  ...captureBinding
} = contextBinding;

const sharedCapture = {
  ...captureBinding,
  document: captureDocument,
  contentHash: createHash('sha256').update(captureDocument).digest('hex'),
};

interface AgentSpec {
  readonly manifestId: string;
  readonly runAgentId: string;
  readonly key: string;
  readonly name: string;
  readonly scope: string;
  readonly timeoutMs: number;
  readonly preflightTokens: number;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
  readonly finding: Finding;
}

const agentAlpha: AgentSpec = {
  manifestId: '00000000-0000-0000-0000-000000000011',
  runAgentId: '00000000-0000-0000-0000-000000000021',
  key: 'alpha-reviewer',
  name: 'Alpha reviewer',
  scope: 'Alpha synthetic scope',
  timeoutMs: 1000,
  preflightTokens: 84,
  usage: { inputTokens: 70, outputTokens: 18 },
  finding: {
    id: 'finding-alpha-1',
    fingerprint: 'fp-alpha-1',
    agentId: 'alpha-reviewer',
    title: 'Alpha advisory finding',
    body: 'Synthetic finding from alpha reviewer.',
    severity: 'low',
    evidenceLevel: 'model_inferred',
    confidence: 0.75,
    file: 'src/alpha.ts',
    status: 'open',
    headSha,
  },
};

const agentBeta: AgentSpec = {
  manifestId: '00000000-0000-0000-0000-000000000012',
  runAgentId: '00000000-0000-0000-0000-000000000022',
  key: 'beta-reviewer',
  name: 'Beta reviewer',
  scope: 'Beta synthetic scope',
  timeoutMs: 2000,
  preflightTokens: 78,
  usage: { inputTokens: 64, outputTokens: 15 },
  finding: {
    id: 'finding-beta-1',
    fingerprint: 'fp-beta-1',
    agentId: 'beta-reviewer',
    title: 'Beta advisory finding',
    body: 'Synthetic finding from beta reviewer.',
    severity: 'low',
    evidenceLevel: 'model_inferred',
    confidence: 0.8,
    file: 'src/beta.ts',
    status: 'open',
    headSha,
  },
};

function makeBinding(spec: AgentSpec, timeoutMs = spec.timeoutMs): TrustedSpecialistStageBinding {
  const document: ValidatedAgentManifestRecord['document'] = {
    schemaVersion: 1,
    key: spec.key,
    name: spec.name,
    version: '1.0.0',
    scope: spec.scope,
    disciplines: ['security'],
    applicability: { paths: ['**'], languages: [], changeSignals: [] },
    evidenceByTier: { '0': [], '1': [], '2': [] },
    rubricRef: { key: `${spec.key}-rubric`, version: '1.0.0' },
    interviewRubricRef: null,
    severityMap: {},
    budgetWeight: 1,
    budget: { maxTurns: 1, maxInputTokens: 1000, maxOutputTokens: 1000, timeoutMs: 10000 },
    fusion: { eligible: false, attribution: 'per-agent' },
    defaultPreset: { key: `${spec.key}-preset`, version: '1.0.0' },
    workflowRef: { key: `${spec.key}-workflow`, version: '1.0.0' },
    outputs: ['findings'],
  };
  return {
    tenantId,
    runId,
    runAgentId: spec.runAgentId,
    headSha,
    stage: 'review',
    manifest: {
      id: spec.manifestId,
      key: spec.key,
      version: document.version,
      name: spec.name,
      checksum: 'trusted',
      document,
    },
    contextPolicy: 'shared-prefix-only/v1',
    reference: { modelId, modelVersion: 1 },
    maxInputTokens: 100,
    maxOutputTokens: 50,
    timeoutMs,
    contextBudgetBytes: 100000,
  };
}

function makeRequest(spec: AgentSpec) {
  return {
    tenantId,
    runId,
    runAgentId: spec.runAgentId,
    headSha,
    stage: 'review',
  };
}

function makeResponse(spec: AgentSpec): ProviderResponse<{ findings: Finding[] }> {
  return {
    provider: 'mock',
    model: 'mock',
    text: '',
    output: { findings: [spec.finding] },
    finishReason: 'stop',
    usage: { ...spec.usage },
  };
}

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

function createBarrier(count: number) {
  const arrived = createDeferred<void>();
  const release = createDeferred<void>();
  let seen = 0;
  return {
    get count() {
      return seen;
    },
    arrived: arrived.promise,
    release: () => release.resolve(),
    async wait(): Promise<void> {
      seen += 1;
      if (seen === count) arrived.resolve();
      await release.promise;
    },
  };
}

function sharedPrefixBytes(invocation: RegistryInvocation<unknown>): Buffer {
  return Buffer.from(JSON.stringify(invocation.messages.slice(0, -1)), 'utf8');
}

function createSharedRepository() {
  const cache = new Map<string, SharedPrContextArtifact>();
  const inFlight = new Map<string, Promise<SharedPrContextArtifact>>();
  let createCount = 0;
  const repository: SharedPrContextArtifactRepository = {
    async getOrCreate(key, create) {
      const id = `${key.tenantId}:${key.runId}`;
      const existing = cache.get(id);
      if (existing !== undefined) return existing;
      let pending = inFlight.get(id);
      if (pending === undefined) {
        createCount += 1;
        pending = create()
          .then((artifact) => {
            cache.set(id, artifact);
            return artifact;
          })
          .finally(() => {
            inFlight.delete(id);
          });
        inFlight.set(id, pending);
      }
      return pending;
    },
  };
  return {
    repository,
    get createCount() {
      return createCount;
    },
  };
}

interface CapturedInvocation {
  readonly preflightInvocation: RegistryInvocation<unknown>;
  readonly preflightSignal: AbortSignal;
  readonly invokeInvocation: RegistryInvocation<unknown>;
  readonly invokeSignal: AbortSignal;
  readonly responseDeferred: Deferred<ProviderResponse<{ findings: Finding[] }>>;
}

function createCohortHarness(specs: readonly [AgentSpec, AgentSpec]) {
  const readerBarrier = createBarrier(2);
  const invokeBarrier = createBarrier(2);
  const sharedRepo = createSharedRepository();
  const byKey = new Map<string, AgentSpec>(specs.map((spec) => [spec.key, spec]));
  const preflightByKey = new Map<
    string,
    { invocation: RegistryInvocation<unknown>; signal: AbortSignal }
  >();
  const invokedByKey = new Map<string, CapturedInvocation>();
  const allInvoked = createDeferred<void>();

  const reader: SpecialistStageDependencies['reader'] = {
    read: vi.fn(async () => {
      await readerBarrier.wait();
      return { binding: contextBinding, capture: sharedCapture };
    }),
  };

  function agentKeyFromInvocation(invocation: RegistryInvocation<unknown>): string {
    const userMessage = invocation.messages.at(-1)?.content ?? '';
    const match = /^Agent:([^;]+);/.exec(userMessage);
    if (!match?.[1] || !byKey.has(match[1])) {
      throw new Error(`Unexpected agent user message: ${userMessage}`);
    }
    return match[1];
  }

  const preflightInputTokens: SpecialistStageDependencies['preflightInputTokens'] = vi.fn(
    async (req, signal) => {
      const key = agentKeyFromInvocation(req.invocation);
      preflightByKey.set(key, { invocation: req.invocation, signal });
      return byKey.get(key)!.preflightTokens;
    },
  );

  const invoke = vi.fn(
    (
      _tenantId: string,
      _reference: TrustedSpecialistStageBinding['reference'],
      invocation: RegistryInvocation<unknown>,
      signal: AbortSignal,
    ): Promise<ProviderResponse<{ findings: Finding[] }>> => {
      const key = agentKeyFromInvocation(invocation);
      const preflight = preflightByKey.get(key);
      if (!preflight) {
        throw new Error(`Invoke entered before preflight for ${key}`);
      }
      const responseDeferred = createDeferred<ProviderResponse<{ findings: Finding[] }>>();
      invokedByKey.set(key, {
        preflightInvocation: preflight.invocation,
        preflightSignal: preflight.signal,
        invokeInvocation: invocation,
        invokeSignal: signal,
        responseDeferred,
      });
      if (invokedByKey.size === 2) {
        allInvoked.resolve();
      }
      // Wait for both agents to enter invoke, ignoring abort so settlement is proved independent.
      return invokeBarrier.wait().then(() => responseDeferred.promise);
    },
  );

  const deps = {
    reader,
    repository: sharedRepo.repository,
    preflightInputTokens,
    runtime: { invoke },
  } as unknown as SpecialistStageDependencies;

  return {
    deps,
    reader,
    readerBarrier,
    invokeBarrier,
    sharedRepo,
    preflightInputTokens,
    invoke,
    allInvoked: allInvoked.promise,
    getCaptured(spec: AgentSpec): CapturedInvocation {
      const captured = invokedByKey.get(spec.key);
      if (!captured) throw new Error(`Missing captured invocation for ${spec.key}`);
      return captured;
    },
  };
}

function assertSharedInvocationInvariants(
  firstSpec: AgentSpec,
  secondSpec: AgentSpec,
  first: CapturedInvocation,
  second: CapturedInvocation,
  parentSignal: AbortSignal,
) {
  // Preflight and invoke receive the exact same frozen invocation object per agent.
  expect(first.preflightInvocation).toBe(first.invokeInvocation);
  expect(second.preflightInvocation).toBe(second.invokeInvocation);
  expect(Object.isFrozen(first.invokeInvocation)).toBe(true);
  expect(Object.isFrozen(second.invokeInvocation)).toBe(true);
  expect(Object.isFrozen(first.invokeInvocation.messages)).toBe(true);
  expect(Object.isFrozen(second.invokeInvocation.messages)).toBe(true);

  // Distinct invocation identities across concurrent siblings.
  expect(first.invokeInvocation).not.toBe(second.invokeInvocation);

  // Distinct abort signals, none shared with the parent controller.
  expect(first.invokeSignal).not.toBe(second.invokeSignal);
  expect(first.invokeSignal).not.toBe(parentSignal);
  expect(second.invokeSignal).not.toBe(parentSignal);
  expect(first.preflightSignal).toBe(first.invokeSignal);
  expect(second.preflightSignal).toBe(second.invokeSignal);

  // Shared context message bytes match between preflight and invoke and across both agents.
  const firstPreflightPrefix = sharedPrefixBytes(first.preflightInvocation);
  const firstInvokePrefix = sharedPrefixBytes(first.invokeInvocation);
  const secondPreflightPrefix = sharedPrefixBytes(second.preflightInvocation);
  const secondInvokePrefix = sharedPrefixBytes(second.invokeInvocation);

  expect(firstInvokePrefix.equals(firstPreflightPrefix)).toBe(true);
  expect(secondInvokePrefix.equals(secondPreflightPrefix)).toBe(true);
  expect(firstInvokePrefix.equals(secondInvokePrefix)).toBe(true);

  // Per-agent trailing user message stays distinct.
  expect(first.invokeInvocation.messages.at(-1)?.content).toBe(
    `Agent:${firstSpec.key};Head:${headSha};Scope:${firstSpec.scope}`,
  );
  expect(second.invokeInvocation.messages.at(-1)?.content).toBe(
    `Agent:${secondSpec.key};Head:${headSha};Scope:${secondSpec.scope}`,
  );
}

function toSpecialistOutcome(
  agentId: string,
  result: SpecialistStageResult,
): SpecialistResultInput {
  if (result.status === 'completed') {
    return { agentId, required: true, status: 'completed' };
  }
  return { agentId, required: true, status: 'missing', details: result.status };
}

function evaluateMandatoryCohort(
  entries: readonly { agentId: string; result: SpecialistStageResult }[],
  requiredSpecialists: readonly string[],
) {
  const findings = entries.flatMap((entry) =>
    entry.result.status === 'completed' ? entry.result.findings : [],
  );
  const decision = computeAgentDecision({ findings });
  const workflow = deriveWorkflowState({
    decision,
    specialists: entries.map((entry) => toSpecialistOutcome(entry.agentId, entry.result)),
    requiredSpecialists: [...requiredSpecialists],
  });
  const check = mapWorkflowStateToCheck({
    state: workflow.state,
    failureMode: 'fail_open',
    mandatoryAgentAffected: workflow.specialistResults.some((item) => item.blocking),
    blockingFindingPresent: decision.outcome === 'blocking',
  });
  return { decision, workflow, check };
}

describe('concurrent specialist stage deadline cohort', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    {
      name: 'alpha times out while beta succeeds',
      timedOutSpec: agentAlpha,
      completedSpec: agentBeta,
    },
    {
      name: 'reversed roles: beta times out while alpha succeeds',
      timedOutSpec: agentBeta,
      completedSpec: agentAlpha,
    },
  ])('$name', async ({ timedOutSpec, completedSpec }) => {
    const parent = new AbortController();
    const h = createCohortHarness([timedOutSpec, completedSpec]);

    const timedOutPromise = executeSpecialistStage(
      makeBinding(timedOutSpec, 1000),
      makeRequest(timedOutSpec),
      h.deps,
      parent.signal,
    );
    const completedPromise = executeSpecialistStage(
      makeBinding(completedSpec, 2000),
      makeRequest(completedSpec),
      h.deps,
      parent.signal,
    );

    await h.readerBarrier.arrived;
    expect(h.readerBarrier.count).toBe(2);
    expect(h.invoke).not.toHaveBeenCalled();

    h.readerBarrier.release();
    await h.allInvoked;
    expect(h.sharedRepo.createCount).toBe(1);
    expect(h.invokeBarrier.count).toBe(2);

    const timedOutCaptured = h.getCaptured(timedOutSpec);
    const completedCaptured = h.getCaptured(completedSpec);
    assertSharedInvocationInvariants(
      timedOutSpec,
      completedSpec,
      timedOutCaptured,
      completedCaptured,
      parent.signal,
    );

    expect(timedOutCaptured.invokeSignal.aborted).toBe(false);
    expect(completedCaptured.invokeSignal.aborted).toBe(false);
    h.invokeBarrier.release();

    await vi.advanceTimersByTimeAsync(999);
    expect(timedOutCaptured.invokeSignal.aborted).toBe(false);
    expect(completedCaptured.invokeSignal.aborted).toBe(false);

    // Reaching the shorter deadline aborts only the timed-out sibling.
    await vi.advanceTimersByTimeAsync(1);
    expect(timedOutCaptured.invokeSignal.aborted).toBe(true);
    expect(completedCaptured.invokeSignal.aborted).toBe(false);
    expect(parent.signal.aborted).toBe(false);

    const timedOutResult = await timedOutPromise;
    expect(timedOutResult).toEqual({ status: 'timed_out', decision: 'incomplete' });

    // A late valid adapter response after timeout cannot replace the timeout or leak to the sibling.
    timedOutCaptured.responseDeferred.resolve(makeResponse(timedOutSpec));
    await flushMicrotasks();
    expect(await timedOutPromise).toEqual({ status: 'timed_out', decision: 'incomplete' });

    // Now let the surviving sibling complete inside its own deadline.
    await vi.advanceTimersByTimeAsync(500);
    expect(completedCaptured.invokeSignal.aborted).toBe(false);
    completedCaptured.responseDeferred.resolve(makeResponse(completedSpec));

    const completedResult = await completedPromise;
    expect(completedResult).toEqual({
      status: 'completed',
      findings: [completedSpec.finding],
      usage: completedSpec.usage,
    });
    expect(parent.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    // Carry both outcomes through mandatory-work decision logic: missing required work cannot pass.
    const required = [timedOutSpec.key, completedSpec.key];
    const outcome = evaluateMandatoryCohort(
      [
        { agentId: timedOutSpec.key, result: timedOutResult },
        { agentId: completedSpec.key, result: completedResult },
      ],
      required,
    );
    expect(outcome.workflow.state).toBe('incomplete');
    expect(outcome.workflow.blocking).toBe(true);
    expect(outcome.workflow.requiresHuman).toBe(true);
    expect(outcome.workflow.reasons).toEqual([
      `required specialist ${timedOutSpec.key} is missing`,
    ]);
    expect(outcome.check.effectiveFailureMode).toBe('fail_closed');
    expect(outcome.check.checkConclusion).toBe('action_required');
    expect(outcome.check.blocking).toBe(true);

    // Omitting the timed-out agent from specialists also remains incomplete and blocking.
    const omittedOutcome = deriveWorkflowState({
      decision: outcome.decision,
      specialists: [{ agentId: completedSpec.key, required: true, status: 'completed' }],
      requiredSpecialists: required,
    });
    expect(omittedOutcome.state).toBe('incomplete');
    expect(omittedOutcome.blocking).toBe(true);
    expect(omittedOutcome.reasons).toEqual([`required specialist ${timedOutSpec.key} is missing`]);
  });

  it('cancels both concurrent stages on explicit parent abort and keeps mandatory work incomplete', async () => {
    const parent = new AbortController();
    const h = createCohortHarness([agentAlpha, agentBeta]);

    const alphaPromise = executeSpecialistStage(
      makeBinding(agentAlpha, 1000),
      makeRequest(agentAlpha),
      h.deps,
      parent.signal,
    );
    const betaPromise = executeSpecialistStage(
      makeBinding(agentBeta, 2000),
      makeRequest(agentBeta),
      h.deps,
      parent.signal,
    );

    await h.readerBarrier.arrived;
    h.readerBarrier.release();
    await h.allInvoked;
    expect(h.sharedRepo.createCount).toBe(1);

    const alphaCaptured = h.getCaptured(agentAlpha);
    const betaCaptured = h.getCaptured(agentBeta);
    assertSharedInvocationInvariants(
      agentAlpha,
      agentBeta,
      alphaCaptured,
      betaCaptured,
      parent.signal,
    );

    const alphaReasons: unknown[] = [];
    const betaReasons: unknown[] = [];
    alphaCaptured.invokeSignal.addEventListener('abort', () => {
      alphaReasons.push(alphaCaptured.invokeSignal.reason);
    });
    betaCaptured.invokeSignal.addEventListener('abort', () => {
      betaReasons.push(betaCaptured.invokeSignal.reason);
    });

    h.invokeBarrier.release();
    await vi.advanceTimersByTimeAsync(250);
    parent.abort(new Error('parent-sensitive-cancel-reason'));
    await flushMicrotasks();

    expect(alphaCaptured.invokeSignal.aborted).toBe(true);
    expect(betaCaptured.invokeSignal.aborted).toBe(true);
    expect(String(alphaReasons[0])).not.toContain('parent-sensitive-cancel-reason');
    expect(String(betaReasons[0])).not.toContain('parent-sensitive-cancel-reason');

    const [alphaResult, betaResult] = await Promise.all([alphaPromise, betaPromise]);
    expect(alphaResult).toEqual({ status: 'cancelled', decision: 'incomplete' });
    expect(betaResult).toEqual({ status: 'cancelled', decision: 'incomplete' });

    // Late valid responses after parent cancellation cannot replace cancelled outcomes.
    alphaCaptured.responseDeferred.resolve(makeResponse(agentAlpha));
    betaCaptured.responseDeferred.resolve(makeResponse(agentBeta));
    await flushMicrotasks();
    expect(await alphaPromise).toEqual({ status: 'cancelled', decision: 'incomplete' });
    expect(await betaPromise).toEqual({ status: 'cancelled', decision: 'incomplete' });
    expect(vi.getTimerCount()).toBe(0);

    const outcome = evaluateMandatoryCohort(
      [
        { agentId: agentAlpha.key, result: alphaResult },
        { agentId: agentBeta.key, result: betaResult },
      ],
      [agentAlpha.key, agentBeta.key],
    );
    expect(outcome.workflow.state).toBe('incomplete');
    expect(outcome.workflow.blocking).toBe(true);
    expect(outcome.workflow.requiresHuman).toBe(true);
    expect(outcome.check.effectiveFailureMode).toBe('fail_closed');
    expect(outcome.check.checkConclusion).toBe('action_required');
    expect(outcome.check.blocking).toBe(true);
  });

  it('allows the cohort to pass only when both required agents complete with non-blocking findings', async () => {
    const parent = new AbortController();
    const h = createCohortHarness([agentAlpha, agentBeta]);

    const alphaPromise = executeSpecialistStage(
      makeBinding(agentAlpha, 1000),
      makeRequest(agentAlpha),
      h.deps,
      parent.signal,
    );
    const betaPromise = executeSpecialistStage(
      makeBinding(agentBeta, 2000),
      makeRequest(agentBeta),
      h.deps,
      parent.signal,
    );

    await h.readerBarrier.arrived;
    h.readerBarrier.release();
    await h.allInvoked;
    h.invokeBarrier.release();

    const alphaCaptured = h.getCaptured(agentAlpha);
    const betaCaptured = h.getCaptured(agentBeta);
    alphaCaptured.responseDeferred.resolve(makeResponse(agentAlpha));
    betaCaptured.responseDeferred.resolve(makeResponse(agentBeta));

    const [alphaResult, betaResult] = await Promise.all([alphaPromise, betaPromise]);
    expect(alphaResult).toEqual({
      status: 'completed',
      findings: [agentAlpha.finding],
      usage: agentAlpha.usage,
    });
    expect(betaResult).toEqual({
      status: 'completed',
      findings: [agentBeta.finding],
      usage: agentBeta.usage,
    });

    const outcome = evaluateMandatoryCohort(
      [
        { agentId: agentAlpha.key, result: alphaResult },
        { agentId: agentBeta.key, result: betaResult },
      ],
      [agentAlpha.key, agentBeta.key],
    );
    expect(outcome.workflow.state).toBe('approved_with_notes');
    expect(outcome.workflow.blocking).toBe(false);
    expect(outcome.check.checkConclusion).toBe('success');
    expect(vi.getTimerCount()).toBe(0);
  });
});
