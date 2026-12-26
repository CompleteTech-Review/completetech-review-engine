import { createHash } from 'node:crypto';
import type { ModelRegistryStore, RegistrySelection, RoutingDecisionRecord } from '@ctr/db';
import { MockProviderAdapter } from '@ctr/review';
import { RegistryRuntime } from '../src/runtime.js';
import { classifyChangedAreas, checkProviderRequest } from '@ctr/core';
import { describe, expect, it, vi } from 'vitest';
import {
  executeRouterStage,
  type RouterStageDependencies,
  type TrustedRouterStageBinding,
} from '../src/router-stage.js';

const id = '00000000-0000-0000-0000-000000000001';
const headSha = 'a'.repeat(40);
const binding: TrustedRouterStageBinding = {
  tenantId: id,
  runId: id,
  snapshotId: id,
  headSha,
  repositoryId: '1',
  pullNumber: 1,
  floor: {
    classification: classifyChangedAreas(['docs/readme.md']),
    context: { risk: 'low' },
    conditions: {},
    policy: { mandatoryAgents: ['required-agent'] },
  },
  floorDepth: 2,
  maxDepth: 5,
  eligibleAgentKeys: ['extra-agent'],
  reference: { modelId: id, modelVersion: 1 },
  maxInputTokens: 100,
  maxOutputTokens: 100,
  timeoutMs: 1000,
};
function harness(
  proposal: unknown = { additionalAgents: ['extra-agent'], depth: 4, justification: 'Check this.' },
) {
  let receipt: RoutingDecisionRecord | null = null;
  const read = vi.fn(async () => receipt);
  const record = vi.fn(async (_key: unknown, value: RoutingDecisionRecord) => {
    receipt ??= value;
    return receipt;
  });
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
  const deps = {
    store: { read, record },
    runtime: { invoke },
    preflightInputTokens: vi.fn(async () => 60),
  } as unknown as RouterStageDependencies;
  return {
    deps,
    read,
    record,
    invoke,
    setReceipt: (value: RoutingDecisionRecord) => {
      receipt = value;
    },
  };
}
describe('opt-in router stage', () => {
  it('preserves the floor and replays without a model call', async () => {
    const h = harness();
    const first = await executeRouterStage(binding, h.deps);
    expect(first).toMatchObject({
      status: 'completed',
      replayed: false,
      decision: {
        depth: 4,
        selectedAgents: expect.arrayContaining(['required-agent', 'extra-agent']),
      },
    });
    expect(await executeRouterStage(binding, h.deps)).toMatchObject({
      status: 'completed',
      replayed: true,
    });
    expect(h.invoke).toHaveBeenCalledTimes(1);
  });
  it('rejects altered replay without dispatch', async () => {
    const h = harness();
    await executeRouterStage(binding, h.deps);
    const value = h.record.mock.results[0]!.value;
    h.setReceipt({ ...(await value), floorDepth: 0 });
    expect(await executeRouterStage(binding, h.deps)).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });
    expect(h.invoke).toHaveBeenCalledTimes(1);
  });
  it('enforces eligibility, depth, and justification limits', async () => {
    for (const proposal of [
      { additionalAgents: ['other'], depth: 3, justification: 'x' },
      { additionalAgents: [], depth: 6, justification: 'x' },
      { additionalAgents: [], depth: 3, justification: 'x'.repeat(4097) },
    ]) {
      const h = harness(proposal);
      expect(await executeRouterStage(binding, h.deps)).toEqual({
        status: 'failed',
        decision: 'incomplete',
      });
      expect(h.record).not.toHaveBeenCalled();
    }
  });
  it('keeps the restricted bot floor and allows an authorized full request', async () => {
    const scope = { repositoryId: '1', pullNumber: 1, headSha };
    const dependencyBot = {
      author: { host: 'github.com', id: '49699333', login: 'dependabot[bot]', type: 'Bot' },
      scope,
    };
    const bot = { ...binding, floor: { ...binding.floor, dependencyBot } };
    const result = await executeRouterStage(bot, harness().deps);
    expect(result).toMatchObject({
      status: 'completed',
      decision: {
        depth: 2,
        selectedAgents: expect.arrayContaining(['release-guard', 'supply-shield']),
      },
    });
    if (result.status === 'completed')
      expect(result.decision.selectedAgents).not.toContain('extra-agent');
    const authorized = {
      ...bot,
      floor: {
        ...bot.floor,
        dependencyBot: {
          ...dependencyBot,
          request: { command: '/review full', actorId: '1', permission: 'write' as const, scope },
        },
      },
    };
    const full = await executeRouterStage(authorized, harness().deps);
    expect(full).toMatchObject({
      status: 'completed',
      decision: { depth: 4, selectedAgents: expect.arrayContaining(['extra-agent']) },
    });
  });
  it.each([{ repositoryId: '2' }, { pullNumber: 2 }])(
    'keeps routing restricted for a same-head full command from another review: %o',
    async (other) => {
      const h = harness();
      const scope = { repositoryId: '1', pullNumber: 1, headSha };
      const dependencyBot = {
        author: { host: 'github.com', id: '49699333', login: 'dependabot[bot]', type: 'Bot' },
        scope,
        request: {
          command: '/review full',
          actorId: '1',
          permission: 'write' as const,
          scope: { ...scope, ...other },
        },
      };
      const floor = { ...binding.floor, reviewScope: scope, dependencyBot };
      const result = await executeRouterStage({ ...binding, floor }, h.deps);
      expect(h.read).toHaveBeenCalledOnce();
      expect(h.invoke).toHaveBeenCalledOnce();
      expect(result).toMatchObject({
        status: 'completed',
        decision: {
          depth: binding.floorDepth,
          selectedAgents: expect.arrayContaining(['release-guard', 'supply-shield']),
        },
      });
      if (result.status === 'completed')
        expect(result.decision.selectedAgents).not.toContain('extra-agent');
    },
  );
  it('rejects an old linked-issue scope before reading or writing receipts', async () => {
    const h = harness();
    const staleScope = { repositoryId: '1', pullNumber: 1, headSha: 'b'.repeat(40) };
    const stale = {
      ...binding,
      floor: {
        ...binding.floor,
        reviewScope: staleScope,
        linkedIssueObservation: {
          scope: staleScope,
          issues: [{ issueNumber: 1, specialistIds: ['old-specialist'] }],
        },
      },
    };
    expect(await executeRouterStage(stale, h.deps)).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });
    expect(h.read).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(h.deps.preflightInputTokens).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
  });
  it.each([
    { repositoryId: '2', pullNumber: 1, headSha },
    { repositoryId: '1', pullNumber: 2, headSha },
  ])('rejects a different admitted review scope before receipt access: %o', async (scope) => {
    for (const withLinkedIssue of [false, true]) {
      const h = harness();
      const dependencyBot = {
        author: { host: 'github.com', id: '49699333', login: 'dependabot[bot]', type: 'Bot' },
        scope,
      };
      const floor = withLinkedIssue
        ? {
            ...binding.floor,
            reviewScope: scope,
            linkedIssueObservation: {
              scope,
              issues: [{ issueNumber: 1, specialistIds: ['other-specialist'] }],
            },
          }
        : { ...binding.floor, dependencyBot };
      expect(await executeRouterStage({ ...binding, floor }, h.deps)).toEqual({
        status: 'failed',
        decision: 'incomplete',
      });
      expect(h.read).not.toHaveBeenCalled();
      expect(h.record).not.toHaveBeenCalled();
      expect(h.deps.preflightInputTokens).not.toHaveBeenCalled();
      expect(h.invoke).not.toHaveBeenCalled();
    }
  });
  it('accepts linked specialists for the admitted review', async () => {
    const scope = { repositoryId: '1', pullNumber: 1, headSha };
    const result = await executeRouterStage(
      {
        ...binding,
        floor: {
          ...binding.floor,
          reviewScope: scope,
          linkedIssueObservation: {
            scope,
            issues: [{ issueNumber: 1, specialistIds: ['linked-specialist'] }],
          },
        },
      },
      harness().deps,
    );
    expect(result).toMatchObject({
      status: 'completed',
      decision: { selectedAgents: expect.arrayContaining(['linked-specialist']) },
    });
  });
  it('rejects missing or invalid admitted review identifiers before receipt access', async () => {
    for (const identifiers of [
      { repositoryId: '', pullNumber: 1 },
      { repositoryId: '1', pullNumber: 0 },
      { repositoryId: undefined, pullNumber: 1 },
    ]) {
      const h = harness();
      expect(
        await executeRouterStage(
          { ...binding, ...identifiers } as TrustedRouterStageBinding,
          h.deps,
        ),
      ).toEqual({ status: 'failed', decision: 'incomplete' });
      expect(h.read).not.toHaveBeenCalled();
    }
  });
  it('cancels stalled work without dispatch', async () => {
    const h = harness();
    const deps = { ...h.deps, preflightInputTokens: () => new Promise<number>(() => {}) };
    const controller = new AbortController();
    const pending = executeRouterStage(binding, deps, controller.signal);
    controller.abort();
    expect(await pending).toEqual({ status: 'cancelled', decision: 'incomplete' });
    expect(h.invoke).not.toHaveBeenCalled();
  });
  it('uses the actual registry runtime with a synthetic adapter', async () => {
    const h = harness();
    const selection: RegistrySelection = {
      activationReview: null,
      connection: {
        id,
        version: 1,
        providerId: 'mock',
        endpointOrigin: 'mock://local',
        vaultReference: 'vault://unused',
        providerFingerprint: `sha256:${createHash('sha256').update('ctr-independent-provider/v1:mock').digest('hex')}`,
        enabled: true,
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
        enabled: true,
        health: {
          status: 'healthy',
          checkedAt: new Date(Date.now() - 1000).toISOString(),
          validUntil: new Date(Date.now() + 60000).toISOString(),
        },
      },
    };
    const unused = async (): Promise<never> => {
      throw new Error('unexpected store operation');
    };
    const store: ModelRegistryStore = {
      getSelection: async () => structuredClone(selection),
      registerConnection: unused,
      registerModel: unused,
      setConnectionEnabled: unused,
      revokeConnection: unused,
      setModelEnabled: unused,
      recordHealth: unused,
      recordProbe: unused,
      listProbes: unused,
    };
    const respond = vi.fn(() => ({
      outcome: 'success' as const,
      text: JSON.stringify({
        additionalAgents: ['extra-agent'],
        depth: 4,
        justification: 'Check this.',
      }),
      usage: { inputTokens: 50, outputTokens: 20 },
    }));
    const runtime = new RegistryRuntime({
      store,
      providers: [
        {
          providerId: 'mock',
          endpointOrigin: 'mock://local',
          requiresCredential: false,
          createAdapter: async () => new MockProviderAdapter({ respond }),
        },
      ],
      resolveCredential: unused,
    });
    expect(await executeRouterStage(binding, { ...h.deps, runtime })).toMatchObject({
      status: 'completed',
      decision: { depth: 4 },
    });
    expect(respond).toHaveBeenCalledOnce();
  });
  it('rejects a conflicting record returned by a concurrent writer', async () => {
    const h = harness();
    const store = {
      ...h.deps.store,
      record: async (_key: unknown, value: RoutingDecisionRecord) => ({
        ...value,
        decision: { ...value.decision, depth: 2 },
      }),
    };
    expect(await executeRouterStage(binding, { ...h.deps, store })).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });
  });
  it('rejects extra response keys and budget overruns', async () => {
    const h = harness({ additionalAgents: [], depth: 2, justification: 'ok', extra: true });
    expect(await executeRouterStage(binding, h.deps)).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });
    const budget = harness();
    expect(
      await executeRouterStage(binding, { ...budget.deps, preflightInputTokens: async () => 101 }),
    ).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(budget.invoke).not.toHaveBeenCalled();
  });
});
