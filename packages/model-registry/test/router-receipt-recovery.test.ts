import type { RoutingDecisionKey, RoutingDecisionRecord, RoutingDecisionStore } from '@ctr/db';
import { checkProviderRequest, classifyChangedAreas } from '@ctr/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  executeRouterStage,
  type RouterStageDependencies,
  type TrustedRouterStageBinding,
} from '../src/router-stage.js';

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const RUN_ID = '00000000-0000-0000-0000-000000000002';
const SNAPSHOT_ID = '00000000-0000-0000-0000-000000000003';
const MODEL_ID = '00000000-0000-0000-0000-000000000004';
const HEAD_SHA = 'a'.repeat(40);
const FIXED_TIME = new Date('2026-01-01T00:00:00.000Z');

const POLICY_MANDATED_AGENT = 'policy-required-agent';
const CLASSIFICATION_AGENTS = ['doc-smith', 'threat-sentinel', 'trust-keeper'] as const;
const ELIGIBLE_AGENT = 'extra-agent';

const binding: TrustedRouterStageBinding = {
  tenantId: TENANT_ID,
  runId: RUN_ID,
  snapshotId: SNAPSHOT_ID,
  headSha: HEAD_SHA,
  repositoryId: '1',
  pullNumber: 1,
  floor: {
    classification: classifyChangedAreas(['docs/readme.md', 'src/auth/login.ts']),
    context: { risk: 'low' },
    conditions: {},
    policy: { mandatoryAgents: [POLICY_MANDATED_AGENT] },
  },
  floorDepth: 2,
  maxDepth: 5,
  eligibleAgentKeys: [ELIGIBLE_AGENT],
  reference: { modelId: MODEL_ID, modelVersion: 1 },
  maxInputTokens: 200,
  maxOutputTokens: 100,
  timeoutMs: 1000,
};

const proposal = {
  additionalAgents: [ELIGIBLE_AGENT],
  depth: 4,
  justification: 'Check auth flow and documentation links.',
};

function keyString(key: RoutingDecisionKey): string {
  return JSON.stringify([key.tenantId, key.runId, key.snapshotId, key.headSha, key.inputDigest]);
}

type RecordFault = 'none' | 'reject_after_save' | 'withhold_after_save' | 'reject_before_save';

interface InMemoryStoreHandle {
  readonly rows: Map<string, RoutingDecisionRecord>;
  readonly getOnlyRecord: () => { key: string; record: RoutingDecisionRecord };
  readonly replaceRecord: (key: string, record: RoutingDecisionRecord) => void;
  readonly createDeps: (fault?: RecordFault) => {
    readonly deps: RouterStageDependencies;
    readonly read: ReturnType<typeof vi.fn>;
    readonly record: ReturnType<typeof vi.fn>;
    readonly preflightInputTokens: ReturnType<typeof vi.fn>;
    readonly invoke: ReturnType<typeof vi.fn>;
  };
}

function createInMemoryStore(): InMemoryStoreHandle {
  const rows = new Map<string, RoutingDecisionRecord>();

  const getOnlyRecord = () => {
    expect(rows.size).toBe(1);
    const [key, record] = rows.entries().next().value!;
    return { key, record: structuredClone(record) };
  };

  const replaceRecord = (key: string, record: RoutingDecisionRecord) => {
    rows.set(key, structuredClone(record));
  };

  const createDeps = (fault: RecordFault = 'none') => {
    const read = vi.fn(async (key: RoutingDecisionKey) => {
      const existing = rows.get(keyString(key));
      return existing ? structuredClone(existing) : null;
    });

    const record = vi.fn(
      async (key: RoutingDecisionKey, value: RoutingDecisionRecord, signal?: AbortSignal) => {
        if (fault === 'reject_before_save') {
          throw new Error('store unavailable before commit');
        }
        const k = keyString(key);
        if (!rows.has(k)) {
          rows.set(k, structuredClone(value));
        }
        const saved = structuredClone(rows.get(k)!);
        if (fault === 'reject_after_save') {
          throw new Error('acknowledgement lost after commit');
        }
        if (fault === 'withhold_after_save') {
          await new Promise<never>((_resolve, reject) => {
            if (signal?.aborted) {
              reject(signal.reason ?? new Error('aborted'));
              return;
            }
            signal?.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), {
              once: true,
            });
          });
        }
        return saved;
      },
    );

    const preflightInputTokens = vi.fn(async () => 60);

    const invoke = vi.fn(async (_tenant, _reference, invocation) => {
      checkProviderRequest(
        'mock',
        { streaming: true, structuredOutput: true },
        { ...invocation, model: 'mock' },
        'invoke',
      );
      return {
        provider: 'mock',
        model: 'mock',
        text: JSON.stringify(proposal),
        output: proposal,
        finishReason: 'stop',
        usage: { inputTokens: 50, outputTokens: 20 },
      };
    });

    const store: RoutingDecisionStore = { read, record };
    const deps: RouterStageDependencies = {
      store,
      runtime: { invoke } as unknown as RouterStageDependencies['runtime'],
      preflightInputTokens,
    };

    return { deps, read, record, preflightInputTokens, invoke };
  };

  return { rows, getOnlyRecord, replaceRecord, createDeps };
}

describe('router receipt recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_TIME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('replays the stored floor and proposal after acknowledgement rejection', async () => {
    const store = createInMemoryStore();
    const firstDeps = store.createDeps('reject_after_save');

    const first = await executeRouterStage(binding, firstDeps.deps);
    expect(first).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(firstDeps.read).toHaveBeenCalledTimes(1);
    expect(firstDeps.preflightInputTokens).toHaveBeenCalledTimes(1);
    expect(firstDeps.invoke).toHaveBeenCalledTimes(1);
    expect(firstDeps.record).toHaveBeenCalledTimes(1);

    const { record: saved } = store.getOnlyRecord();
    expect(saved.decision.mandatoryAgents).toContain(POLICY_MANDATED_AGENT);
    for (const agent of CLASSIFICATION_AGENTS) {
      expect(saved.decision.mandatoryAgents).toContain(agent);
      expect(saved.decision.selectedAgents).toContain(agent);
    }
    expect(saved.decision.selectedAgents).toContain(POLICY_MANDATED_AGENT);
    expect(saved.decision.selectedAgents).toContain(ELIGIBLE_AGENT);
    expect(saved.decision.depth).toBe(4);
    expect(saved.decision.justification).toBe(proposal.justification);

    const restartDeps = store.createDeps('none');
    const replayed = await executeRouterStage(binding, restartDeps.deps);
    expect(replayed).toEqual({
      status: 'completed',
      replayed: true,
      decision: saved.decision,
    });
    expect(restartDeps.read).toHaveBeenCalledTimes(1);
    expect(restartDeps.preflightInputTokens).toHaveBeenCalledTimes(0);
    expect(restartDeps.invoke).toHaveBeenCalledTimes(0);
    expect(restartDeps.record).toHaveBeenCalledTimes(0);
  });

  it('replays the stored decision when acknowledgement is withheld until cancellation', async () => {
    const store = createInMemoryStore();
    const firstDeps = store.createDeps('withhold_after_save');
    const controller = new AbortController();

    const firstPromise = executeRouterStage(binding, firstDeps.deps, controller.signal);
    await vi.waitFor(() => {
      expect(store.rows.size).toBe(1);
    });
    controller.abort();

    const first = await firstPromise;
    expect(first).toEqual({ status: 'cancelled', decision: 'incomplete' });
    expect(firstDeps.read).toHaveBeenCalledTimes(1);
    expect(firstDeps.preflightInputTokens).toHaveBeenCalledTimes(1);
    expect(firstDeps.invoke).toHaveBeenCalledTimes(1);
    expect(firstDeps.record).toHaveBeenCalledTimes(1);

    const { record: saved } = store.getOnlyRecord();
    const restartDeps = store.createDeps('none');
    const replayed = await executeRouterStage(binding, restartDeps.deps);
    expect(replayed).toEqual({
      status: 'completed',
      replayed: true,
      decision: saved.decision,
    });
    expect(restartDeps.read).toHaveBeenCalledTimes(1);
    expect(restartDeps.preflightInputTokens).toHaveBeenCalledTimes(0);
    expect(restartDeps.invoke).toHaveBeenCalledTimes(0);
    expect(restartDeps.record).toHaveBeenCalledTimes(0);
  });

  it('replays the stored decision when acknowledgement is withheld until timeout', async () => {
    const store = createInMemoryStore();
    const firstDeps = store.createDeps('withhold_after_save');

    const firstPromise = executeRouterStage(binding, firstDeps.deps);
    await vi.waitFor(() => {
      expect(store.rows.size).toBe(1);
    });
    await vi.advanceTimersByTimeAsync(binding.timeoutMs);

    const first = await firstPromise;
    expect(first).toEqual({ status: 'timed_out', decision: 'incomplete' });
    expect(firstDeps.preflightInputTokens).toHaveBeenCalledTimes(1);
    expect(firstDeps.invoke).toHaveBeenCalledTimes(1);
    expect(firstDeps.record).toHaveBeenCalledTimes(1);

    const { record: saved } = store.getOnlyRecord();
    const restartDeps = store.createDeps('none');
    const replayed = await executeRouterStage(binding, restartDeps.deps);
    expect(replayed).toEqual({
      status: 'completed',
      replayed: true,
      decision: saved.decision,
    });
    expect(restartDeps.read).toHaveBeenCalledTimes(1);
    expect(restartDeps.preflightInputTokens).toHaveBeenCalledTimes(0);
    expect(restartDeps.invoke).toHaveBeenCalledTimes(0);
    expect(restartDeps.record).toHaveBeenCalledTimes(0);
  });

  it('dispatches fresh work on restart when failure occurs before commit', async () => {
    const store = createInMemoryStore();
    const firstDeps = store.createDeps('reject_before_save');

    const first = await executeRouterStage(binding, firstDeps.deps);
    expect(first).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(store.rows.size).toBe(0);
    expect(firstDeps.preflightInputTokens).toHaveBeenCalledTimes(1);
    expect(firstDeps.invoke).toHaveBeenCalledTimes(1);
    expect(firstDeps.record).toHaveBeenCalledTimes(1);

    const restartDeps = store.createDeps('none');
    const second = await executeRouterStage(binding, restartDeps.deps);
    expect(second).toMatchObject({
      status: 'completed',
      replayed: false,
      decision: {
        depth: 4,
        justification: proposal.justification,
      },
    });
    expect(restartDeps.read).toHaveBeenCalledTimes(1);
    expect(restartDeps.preflightInputTokens).toHaveBeenCalledTimes(1);
    expect(restartDeps.invoke).toHaveBeenCalledTimes(1);
    expect(restartDeps.record).toHaveBeenCalledTimes(1);

    const { record: saved } = store.getOnlyRecord();
    expect(saved.decision.selectedAgents).toContain(POLICY_MANDATED_AGENT);
    for (const agent of CLASSIFICATION_AGENTS) {
      expect(saved.decision.selectedAgents).toContain(agent);
    }
    expect(saved.decision.selectedAgents).toContain(ELIGIBLE_AGENT);
  });

  it.each([POLICY_MANDATED_AGENT, ...CLASSIFICATION_AGENTS])(
    'refuses a damaged record missing required agent %s without redispatch',
    async (missingAgent) => {
      const store = createInMemoryStore();
      const seedDeps = store.createDeps('none');
      const seeded = await executeRouterStage(binding, seedDeps.deps);
      expect(seeded.status).toBe('completed');

      const { key, record: saved } = store.getOnlyRecord();
      store.replaceRecord(key, {
        ...saved,
        decision: {
          ...saved.decision,
          selectedAgents: saved.decision.selectedAgents.filter((agent) => agent !== missingAgent),
        },
      });

      const restartDeps = store.createDeps('none');
      const result = await executeRouterStage(binding, restartDeps.deps);
      expect(result).toEqual({ status: 'failed', decision: 'incomplete' });
      expect(restartDeps.read).toHaveBeenCalledTimes(1);
      expect(restartDeps.preflightInputTokens).toHaveBeenCalledTimes(0);
      expect(restartDeps.invoke).toHaveBeenCalledTimes(0);
      expect(restartDeps.record).toHaveBeenCalledTimes(0);
    },
  );
});
