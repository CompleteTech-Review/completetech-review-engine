import { checkProviderRequest, classifyChangedAreas } from '@ctr/core';
import type { RoutingDecisionRecord, RoutingDecisionStore } from '@ctr/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  admitReservation,
  type PreflightDependencies,
  type PreflightEvidence,
  type PreflightRequest,
  type PreflightResult,
  type PreflightSelection,
} from '../src/reservation-preflight.js';
import {
  executeRouterStage,
  type RouterStageDependencies,
  type RouterStageResult,
  type TrustedRouterStageBinding,
} from '../src/router-stage.js';

const fixedNow = 1_800_000_000_000;
const tenantId = '00000000-0000-0000-0000-000000000001';
const runId = '00000000-0000-0000-0000-000000000002';
const snapshotId = '00000000-0000-0000-0000-000000000003';
const connectionId = '00000000-0000-0000-0000-000000000004';
const modelId = '00000000-0000-0000-0000-000000000005';
const modelVersion = 1;
const modelAlias = 'mock-router-v1';
const headSha = 'a'.repeat(40);

const selection: PreflightSelection = {
  tenantId,
  connectionId,
  connectionVersion: 1,
  providerId: 'mock',
  modelId,
  modelVersion,
  modelAlias,
  region: 'eu',
};

const preflightRequest: PreflightRequest = {
  selection,
  operation: 'invoke',
  maxCostMicros: 100,
  requireStructuredOutput: true,
};

const binding: TrustedRouterStageBinding = {
  tenantId,
  runId,
  snapshotId,
  repositoryId: '1',
  pullNumber: 1,
  headSha,
  floor: {
    classification: classifyChangedAreas(['docs/readme.md']),
    context: { risk: 'low' },
    conditions: {},
    policy: { mandatoryAgents: ['required-agent'] },
  },
  floorDepth: 2,
  maxDepth: 5,
  eligibleAgentKeys: ['extra-agent'],
  reference: { modelId, modelVersion },
  maxInputTokens: 100,
  maxOutputTokens: 100,
  timeoutMs: 1000,
};

const item = <T>(value: T) => ({
  selection: { ...selection },
  checkedAt: fixedNow - 1000,
  validUntil: fixedNow + 20_000,
  value,
});

const validEvidence = (): PreflightEvidence => ({
  authorization: item(true),
  capabilities: item({ streaming: true, structuredOutput: true }),
  region: item(['eu']),
  spend: item({
    status: 'reserved',
    reservationRemainingMicros: 100,
    runRemainingMicros: null,
    dailyRemainingMicros: null,
    monthlyRemainingMicros: null,
  }),
  health: item('healthy'),
});

type StartOutcome<T> =
  | {
      readonly started: true;
      readonly admission: PreflightResult<T>;
      readonly stage: RouterStageResult;
    }
  | {
      readonly started: false;
      readonly admission: Extract<PreflightResult<T>, { allowed: false }>;
    };

/** Test-only composition: start the router stage only after reservation preflight admits. */
async function startRouterAfterPreflight<T>(
  request: PreflightRequest,
  preflightDeps: PreflightDependencies<T>,
  stageBinding: TrustedRouterStageBinding,
  routerDeps: RouterStageDependencies,
  signal?: AbortSignal,
): Promise<StartOutcome<T>> {
  const admission = await admitReservation(request, preflightDeps, signal);
  if (!admission.allowed) return { started: false, admission };
  const stage = await executeRouterStage(stageBinding, routerDeps, signal);
  return { started: true, admission, stage };
}

function createFixture(
  evidence: PreflightEvidence = validEvidence(),
  options: {
    readEvidence?: PreflightDependencies<string>['readEvidence'];
    reserve?: PreflightDependencies<string>['reserve'];
  } = {},
) {
  const events: string[] = [];
  const proposal = {
    additionalAgents: ['extra-agent'],
    depth: 4,
    justification: 'Check the change.',
  };
  let receipt: RoutingDecisionRecord | null = null;

  const readEvidence = vi.fn(
    options.readEvidence ??
      (async () => {
        events.push('readEvidence');
        return evidence;
      }),
  );
  const reserve = vi.fn(
    options.reserve ??
      (async () => {
        events.push('reserve');
        return 'reservation-1';
      }),
  );

  const read = vi.fn<RoutingDecisionStore['read']>(async () => {
    events.push('store.read');
    return receipt;
  });
  const record = vi.fn<RoutingDecisionStore['record']>(async (_key, value) => {
    events.push('store.record');
    receipt ??= value;
    return receipt;
  });
  const preflightInputTokens = vi.fn<RouterStageDependencies['preflightInputTokens']>(async () => {
    events.push('preflightInputTokens');
    return 60;
  });
  const invoke = vi.fn(
    async (
      _tenantId: string,
      _reference: { modelId: string; modelVersion: number },
      invocation: Parameters<RouterStageDependencies['runtime']['invoke']>[2],
    ) => {
      events.push('runtime.invoke');
      checkProviderRequest(
        'mock',
        { streaming: true, structuredOutput: true },
        { ...invocation, model: modelAlias },
        'invoke',
      );
      return {
        provider: 'mock',
        model: modelAlias,
        text: JSON.stringify(proposal),
        output: proposal,
        finishReason: 'stop' as const,
        usage: { inputTokens: 50, outputTokens: 20 },
      };
    },
  );

  const store: RoutingDecisionStore = { read, record };
  const preflightDeps: PreflightDependencies<string> = { readEvidence, reserve };
  const routerDeps: RouterStageDependencies = {
    runtime: { invoke } as unknown as RouterStageDependencies['runtime'],
    store,
    preflightInputTokens,
  };

  return {
    events,
    preflightDeps,
    routerDeps,
    readEvidence,
    reserve,
    read,
    record,
    preflightInputTokens,
    invoke,
  };
}

function expectZeroRouterOperations(fixture: ReturnType<typeof createFixture>) {
  expect(fixture.read).not.toHaveBeenCalled();
  expect(fixture.preflightInputTokens).not.toHaveBeenCalled();
  expect(fixture.invoke).not.toHaveBeenCalled();
  expect(fixture.record).not.toHaveBeenCalled();
}

describe('preflight to router stage start replay', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('orders evidence read, reservation, receipt lookup, token preflight, invocation, and recording on success', async () => {
    const fixture = createFixture();
    const outcome = await startRouterAfterPreflight(
      preflightRequest,
      fixture.preflightDeps,
      binding,
      fixture.routerDeps,
    );

    expect(outcome).toMatchObject({
      started: true,
      admission: { allowed: true, reservation: 'reservation-1' },
      stage: {
        status: 'completed',
        replayed: false,
        decision: {
          depth: 4,
          selectedAgents: expect.arrayContaining(['required-agent', 'extra-agent']),
        },
      },
    });
    expect(fixture.events).toEqual([
      'readEvidence',
      'reserve',
      'store.read',
      'preflightInputTokens',
      'runtime.invoke',
      'store.record',
    ]);
    expect(fixture.reserve).toHaveBeenCalledOnce();
    expect(fixture.reserve.mock.calls[0]?.[0]).toEqual(preflightRequest);
    expect(fixture.read).toHaveBeenCalledOnce();
    expect(fixture.read.mock.calls[0]?.[0]).toMatchObject({
      tenantId,
      runId,
      snapshotId,
      headSha,
    });
    expect(fixture.invoke).toHaveBeenCalledOnce();
    expect(fixture.invoke.mock.calls[0]?.[0]).toBe(tenantId);
    expect(fixture.invoke.mock.calls[0]?.[1]).toEqual({ modelId, modelVersion });
    expect(fixture.record).toHaveBeenCalledOnce();
  });

  it.each([
    {
      name: 'authorization',
      reason: 'authorization' as const,
      mutate: (evidence: PreflightEvidence) => {
        evidence.authorization = item(false);
      },
    },
    {
      name: 'structured output capability',
      reason: 'capabilities' as const,
      mutate: (evidence: PreflightEvidence) => {
        evidence.capabilities = item({ streaming: true, structuredOutput: false });
      },
    },
    {
      name: 'region',
      reason: 'region' as const,
      mutate: (evidence: PreflightEvidence) => {
        evidence.region = item(['us']);
      },
    },
    {
      name: 'spend',
      reason: 'spend' as const,
      mutate: (evidence: PreflightEvidence) => {
        evidence.spend = item({
          ...evidence.spend.value,
          reservationRemainingMicros: preflightRequest.maxCostMicros - 1,
        });
      },
    },
    {
      name: 'health',
      reason: 'health' as const,
      mutate: (evidence: PreflightEvidence) => {
        evidence.health = item('unhealthy');
      },
    },
  ])(
    'denies $name with a bounded reason, zero reservations, and zero router operations',
    async ({ reason, mutate }) => {
      const evidence = validEvidence();
      mutate(evidence);
      const fixture = createFixture(evidence);

      const outcome = await startRouterAfterPreflight(
        preflightRequest,
        fixture.preflightDeps,
        binding,
        fixture.routerDeps,
      );

      expect(outcome).toEqual({
        started: false,
        admission: { allowed: false, reason },
      });
      expect(fixture.events).toEqual(['readEvidence']);
      expect(fixture.reserve).not.toHaveBeenCalled();
      expectZeroRouterOperations(fixture);
    },
  );

  it('fails closed on an ambiguous reservation exception without retry or stage start', async () => {
    let events: string[] = [];
    const fixture = createFixture(validEvidence(), {
      reserve: async () => {
        events.push('reserve');
        throw new Error('ambiguous private reservation failure');
      },
    });
    events = fixture.events;

    const outcome = await startRouterAfterPreflight(
      preflightRequest,
      fixture.preflightDeps,
      binding,
      fixture.routerDeps,
    );

    expect(outcome).toEqual({
      started: false,
      admission: { allowed: false, reason: 'unavailable' },
    });
    expect(fixture.events).toEqual(['readEvidence', 'reserve']);
    expect(fixture.reserve).toHaveBeenCalledOnce();
    expectZeroRouterOperations(fixture);
  });

  it('cancels while awaiting evidence without reservation, retry, or stage start', async () => {
    const controller = new AbortController();
    let resolveEvidence!: (value: PreflightEvidence) => void;
    let events: string[] = [];
    const fixture = createFixture(validEvidence(), {
      readEvidence: () => {
        events.push('readEvidence');
        return new Promise<PreflightEvidence>((resolve) => {
          resolveEvidence = resolve;
        });
      },
    });
    events = fixture.events;

    const pending = startRouterAfterPreflight(
      preflightRequest,
      fixture.preflightDeps,
      binding,
      fixture.routerDeps,
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();

    const outcome = await pending;
    resolveEvidence(validEvidence());
    await Promise.resolve();

    expect(outcome).toEqual({
      started: false,
      admission: { allowed: false, reason: 'cancelled' },
    });
    expect(fixture.events).toEqual(['readEvidence']);
    expect(fixture.readEvidence).toHaveBeenCalledOnce();
    expect(fixture.reserve).not.toHaveBeenCalled();
    expectZeroRouterOperations(fixture);
  });
});
