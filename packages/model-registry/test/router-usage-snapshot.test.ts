import type { RoutingDecisionRecord } from '@ctr/db';
import { classifyChangedAreas, checkProviderRequest } from '@ctr/core';
import { describe, expect, it, vi } from 'vitest';
import {
  executeRouterStage,
  type RouterStageDependencies,
  type TrustedRouterStageBinding,
} from '../src/router-stage.js';

const id = '00000000-0000-0000-0000-000000000001';
const headSha = 'a'.repeat(40);
const defaultProposal = {
  additionalAgents: ['extra-agent'],
  depth: 4,
  justification: 'Check this.',
};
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

function harness(responseFactory: () => unknown, preflightTokens = 60) {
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
    return responseFactory();
  });
  const deps = {
    store: { read, record },
    runtime: { invoke },
    preflightInputTokens: vi.fn(async () => preflightTokens),
  } as unknown as RouterStageDependencies;
  return { deps, read, record, invoke };
}

function makeResponse(usage: unknown, proposal: unknown = defaultProposal) {
  return {
    provider: 'mock',
    model: 'mock',
    text: JSON.stringify(proposal),
    output: proposal,
    finishReason: 'stop',
    usage,
  };
}

function makeUsageObject(usageFactory: (read: number) => unknown) {
  let reads = 0;
  return {
    response: {
      provider: 'mock',
      model: 'mock',
      text: JSON.stringify(defaultProposal),
      output: defaultProposal,
      finishReason: 'stop',
      get usage() {
        reads += 1;
        return usageFactory(reads);
      },
    },
    getReads: () => reads,
  };
}

describe('router stage usage snapshot', () => {
  it('rejects an initially excessive input count that drops below the preflight ceiling on re-read', async () => {
    let inputReads = 0;
    let outputReads = 0;
    const { response, getReads } = makeUsageObject((read) =>
      read === 1
        ? {
            get inputTokens() {
              inputReads += 1;
              return inputReads === 1 ? 61 : 50;
            },
            get outputTokens() {
              outputReads += 1;
              return 20;
            },
          }
        : { inputTokens: 50, outputTokens: 20 },
    );
    const h = harness(() => response, 60);

    expect(await executeRouterStage(binding, h.deps)).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });
    expect(h.record).not.toHaveBeenCalled();
    expect(getReads()).toBe(1);
    expect(inputReads).toBe(1);
    expect(outputReads).toBe(1);
  });

  it('rejects a swapped usage object when the first observation exceeds the preflight ceiling', async () => {
    const { response, getReads } = makeUsageObject((read) =>
      read === 1 ? { inputTokens: 61, outputTokens: 20 } : { inputTokens: 50, outputTokens: 20 },
    );
    const h = harness(() => response, 60);

    expect(await executeRouterStage(binding, h.deps)).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });
    expect(h.record).not.toHaveBeenCalled();
    expect(getReads()).toBe(1);
  });

  it('rejects negative output that becomes zero on re-read', async () => {
    let outputReads = 0;
    const h = harness(() =>
      makeResponse({
        inputTokens: 50,
        get outputTokens() {
          outputReads += 1;
          return outputReads === 1 ? -1 : 0;
        },
      }),
    );

    expect(await executeRouterStage(binding, h.deps)).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });
    expect(h.record).not.toHaveBeenCalled();
    expect(outputReads).toBe(1);
  });

  it('rejects fractional output and ignores a later fractional read after a valid snapshot', async () => {
    let badFirstReads = 0;
    const badFirst = harness(() =>
      makeResponse({
        inputTokens: 50,
        get outputTokens() {
          badFirstReads += 1;
          return badFirstReads === 1 ? 1.5 : 1;
        },
      }),
    );
    expect(await executeRouterStage(binding, badFirst.deps)).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });
    expect(badFirst.record).not.toHaveBeenCalled();
    expect(badFirstReads).toBe(1);

    let goodFirstReads = 0;
    const goodFirst = harness(() =>
      makeResponse({
        inputTokens: 50,
        get outputTokens() {
          goodFirstReads += 1;
          return goodFirstReads === 1 ? 1 : 1.5;
        },
      }),
    );
    expect(await executeRouterStage(binding, goodFirst.deps)).toMatchObject({
      status: 'completed',
      replayed: false,
      decision: {
        depth: 4,
        selectedAgents: expect.arrayContaining(['required-agent', 'extra-agent']),
      },
    });
    expect(goodFirst.record).toHaveBeenCalledTimes(1);
    expect(goodFirstReads).toBe(1);
  });

  it('rejects throwing usage and token accessors without recording a receipt', async () => {
    const throwingCases = [
      () => ({
        ...makeResponse({ inputTokens: 50, outputTokens: 20 }),
        get usage(): never {
          throw new Error('usage accessor failed');
        },
      }),
      () =>
        makeResponse({
          get inputTokens(): never {
            throw new Error('inputTokens accessor failed');
          },
          outputTokens: 20,
        }),
      () =>
        makeResponse({
          inputTokens: 50,
          get outputTokens(): never {
            throw new Error('outputTokens accessor failed');
          },
        }),
    ];

    for (const factory of throwingCases) {
      const h = harness(factory);
      expect(await executeRouterStage(binding, h.deps)).toEqual({
        status: 'failed',
        decision: 'incomplete',
      });
      expect(h.record).not.toHaveBeenCalled();
    }
  });

  it('rejects missing, non-object, zero-input, and non-safe-integer usage values', async () => {
    for (const usage of [
      undefined,
      null,
      '50',
      { inputTokens: 0, outputTokens: 0 },
      { inputTokens: 50, outputTokens: Number.MAX_SAFE_INTEGER + 1 },
      { inputTokens: Number.POSITIVE_INFINITY, outputTokens: 0 },
      { inputTokens: 50, outputTokens: Number.NaN },
    ]) {
      const h = harness(() => makeResponse(usage));
      expect(await executeRouterStage(binding, h.deps)).toEqual({
        status: 'failed',
        decision: 'incomplete',
      });
      expect(h.record).not.toHaveBeenCalled();
    }
  });

  it('accepts exact lower and upper limits and rejects values one past the limit', async () => {
    for (const [preflight, usage] of [
      [60, { inputTokens: 1, outputTokens: 0 }],
      [60, { inputTokens: 60, outputTokens: 100 }],
      [100, { inputTokens: 100, outputTokens: 100 }],
    ] as const) {
      const h = harness(() => makeResponse(usage), preflight);
      expect(await executeRouterStage(binding, h.deps)).toMatchObject({
        status: 'completed',
        replayed: false,
      });
      expect(h.record).toHaveBeenCalledTimes(1);
    }

    for (const [preflight, usage] of [
      [60, { inputTokens: 61, outputTokens: 100 }],
      [60, { inputTokens: 60, outputTokens: 101 }],
      [100, { inputTokens: 101, outputTokens: 0 }],
    ] as const) {
      const h = harness(() => makeResponse(usage), preflight);
      expect(await executeRouterStage(binding, h.deps)).toEqual({
        status: 'failed',
        decision: 'incomplete',
      });
      expect(h.record).not.toHaveBeenCalled();
    }
  });

  it('preserves mandatory agents and replays a valid response without invoking the adapter again', async () => {
    let usageReads = 0;
    let inputReads = 0;
    let outputReads = 0;
    const { response } = makeUsageObject((read) => {
      usageReads = read;
      return {
        get inputTokens() {
          inputReads += 1;
          return inputReads === 1 ? 50 : 999;
        },
        get outputTokens() {
          outputReads += 1;
          return outputReads === 1 ? 20 : -1;
        },
      };
    });
    const h = harness(() => response, 60);

    const first = await executeRouterStage(binding, h.deps);
    expect(first).toMatchObject({
      status: 'completed',
      replayed: false,
      decision: {
        depth: 4,
        selectedAgents: expect.arrayContaining(['required-agent', 'extra-agent']),
      },
    });
    expect(usageReads).toBe(1);
    expect(inputReads).toBe(1);
    expect(outputReads).toBe(1);

    const second = await executeRouterStage(binding, h.deps);
    expect(second).toMatchObject({
      status: 'completed',
      replayed: true,
      decision: {
        depth: 4,
        selectedAgents: expect.arrayContaining(['required-agent', 'extra-agent']),
      },
    });
    expect(h.invoke).toHaveBeenCalledTimes(1);
  });
});
