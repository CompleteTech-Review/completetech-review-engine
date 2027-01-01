import { describe, expect, it } from 'vitest';
import { buildProbeGapInventory } from '../src/probe-gap-inventory.js';
import {
  buildProbeGapRevisionDelta,
  type ProbeGapRevisionDelta,
} from '../src/probe-gap-revision-delta.js';
import type { ProbeRequirementBatchInput } from '../src/probe-requirement-batch.js';

const TENANT_A = '00000000-0000-4000-8000-000000000001';
const TENANT_B = '00000000-0000-4000-8000-000000000002';

const targetAV1 = {
  modelId: 'model-a',
  modelVersion: 1,
  connectionId: 'connection-a',
  connectionVersion: 5,
} as const;

const targetARev6 = {
  ...targetAV1,
  connectionVersion: 6,
} as const;

const targetAV2 = {
  ...targetAV1,
  modelVersion: 2,
} as const;

const targetB = {
  modelId: 'model-b',
  modelVersion: 1,
  connectionId: 'connection-b',
  connectionVersion: 1,
} as const;

function expectDeeplyFrozen(value: unknown): void {
  if (typeof value !== 'object' || value === null) return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const child of Object.values(value)) {
    expectDeeplyFrozen(child);
  }
}

function makeBatch(
  overrides: Partial<ProbeRequirementBatchInput> = {},
): ProbeRequirementBatchInput {
  return {
    tenantId: TENANT_A,
    requirements: [
      {
        alias: 'primary',
        capabilities: ['streaming'],
        requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
        requiredContextTokens: 8192,
      },
    ],
    snapshot: [
      {
        alias: 'primary',
        model: targetAV1.modelId,
        capabilities: { streaming: true, structuredOutput: true },
        target: targetAV1,
      },
    ],
    observations: [
      {
        target: targetAV1,
        structuredOutput: { observed: true },
        toolCall: { completed: true, callId: 'call-1', resultCallId: 'call-1' },
        acceptedContextTokens: 8192,
      },
    ],
    ...overrides,
  };
}

describe('buildProbeGapRevisionDelta', () => {
  it('reports regressions when a stale observation remains after connection revision rollover', () => {
    const baseline = makeBatch();
    const candidate = makeBatch({
      snapshot: [
        {
          alias: 'primary',
          model: targetARev6.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetARev6,
        },
      ],
      // Stale observation still targets connectionVersion 5.
      observations: baseline.observations,
    });

    const delta = buildProbeGapRevisionDelta({ baseline, candidate });

    expect(delta.tenantId).toBe(TENANT_A);
    expect(delta.baseline).toEqual(buildProbeGapInventory(baseline));
    expect(delta.candidate).toEqual(buildProbeGapInventory(candidate));
    expect(delta.baseline.satisfied).toBe(true);
    expect(delta.candidate.satisfied).toBe(false);
    expect(delta.entries).toEqual([
      {
        alias: 'primary',
        capability: 'structuredOutput',
        change: 'regressed',
        targetChanged: true,
        contextLimitChanged: false,
        baseline: { target: targetAV1, status: 'verified' },
        candidate: { target: targetARev6, status: 'missing' },
      },
      {
        alias: 'primary',
        capability: 'toolCalls',
        change: 'regressed',
        targetChanged: true,
        contextLimitChanged: false,
        baseline: { target: targetAV1, status: 'verified' },
        candidate: { target: targetARev6, status: 'missing' },
      },
      {
        alias: 'primary',
        capability: 'context',
        change: 'regressed',
        targetChanged: true,
        contextLimitChanged: false,
        baseline: { target: targetAV1, status: 'verified', requiredContextTokens: 8192 },
        candidate: { target: targetARev6, status: 'missing', requiredContextTokens: 8192 },
      },
    ]);
    expect(delta.summary).toEqual({
      regressed: 3,
      recovered: 0,
      persistentGap: 0,
      verified: 0,
      requirementAdded: 0,
      requirementRemoved: 0,
      targetChanged: 3,
      contextLimitChanged: 0,
    });
    expectDeeplyFrozen(delta);
  });

  it('tracks model version rollover and distinguishes verified, regressed, recovered, and persistent gaps', () => {
    const baseline = makeBatch({
      requirements: [
        {
          alias: 'primary',
          capabilities: [],
          requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
          requiredContextTokens: 8192,
        },
      ],
      observations: [
        {
          target: targetAV1,
          structuredOutput: { observed: true },
          toolCall: { completed: false, callId: 'call-1', resultCallId: 'call-2' },
          // context intentionally missing
        },
      ],
    });
    const candidate = makeBatch({
      requirements: [
        {
          alias: 'primary',
          capabilities: [],
          requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
          requiredContextTokens: 8192,
        },
      ],
      snapshot: [
        {
          alias: 'primary',
          model: targetAV2.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetAV2,
        },
      ],
      observations: [
        {
          target: targetAV2,
          structuredOutput: { observed: false },
          toolCall: { completed: true, callId: 'call-3', resultCallId: 'call-3' },
          acceptedContextTokens: 4096,
        },
      ],
    });

    const delta = buildProbeGapRevisionDelta({ baseline, candidate });

    expect(delta.entries).toEqual([
      {
        alias: 'primary',
        capability: 'structuredOutput',
        change: 'regressed',
        targetChanged: true,
        contextLimitChanged: false,
        baseline: { target: targetAV1, status: 'verified' },
        candidate: { target: targetAV2, status: 'insufficient' },
      },
      {
        alias: 'primary',
        capability: 'toolCalls',
        change: 'recovered',
        targetChanged: true,
        contextLimitChanged: false,
        baseline: { target: targetAV1, status: 'insufficient' },
        candidate: { target: targetAV2, status: 'verified' },
      },
      {
        alias: 'primary',
        capability: 'context',
        change: 'persistentGap',
        targetChanged: true,
        contextLimitChanged: false,
        baseline: { target: targetAV1, status: 'missing', requiredContextTokens: 8192 },
        candidate: { target: targetAV2, status: 'insufficient', requiredContextTokens: 8192 },
      },
    ]);
    expect(delta.summary).toEqual({
      regressed: 1,
      recovered: 1,
      persistentGap: 1,
      verified: 0,
      requirementAdded: 0,
      requirementRemoved: 0,
      targetChanged: 3,
      contextLimitChanged: 0,
    });
  });

  it('keeps two aliases sharing a target independent when their context needs differ', () => {
    const baseline = makeBatch({
      requirements: [
        {
          alias: 'small-route',
          capabilities: [],
          requiredProbeCapabilities: ['context'],
          requiredContextTokens: 4096,
        },
        {
          alias: 'large-route',
          capabilities: [],
          requiredProbeCapabilities: ['context'],
          requiredContextTokens: 16384,
        },
      ],
      snapshot: [
        {
          alias: 'small-route',
          model: targetAV1.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetAV1,
        },
        {
          alias: 'large-route',
          model: targetAV1.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetAV1,
        },
      ],
      observations: [{ target: targetAV1, acceptedContextTokens: 16384 }],
    });
    const candidate = makeBatch({
      requirements: baseline.requirements,
      snapshot: [
        {
          alias: 'small-route',
          model: targetARev6.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetARev6,
        },
        {
          alias: 'large-route',
          model: targetARev6.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetARev6,
        },
      ],
      observations: [{ target: targetARev6, acceptedContextTokens: 8192 }],
    });

    const delta = buildProbeGapRevisionDelta({ baseline, candidate });

    expect(delta.entries).toEqual([
      {
        alias: 'large-route',
        capability: 'context',
        change: 'regressed',
        targetChanged: true,
        contextLimitChanged: false,
        baseline: { target: targetAV1, status: 'verified', requiredContextTokens: 16384 },
        candidate: { target: targetARev6, status: 'insufficient', requiredContextTokens: 16384 },
      },
      {
        alias: 'small-route',
        capability: 'context',
        change: 'verified',
        targetChanged: true,
        contextLimitChanged: false,
        baseline: { target: targetAV1, status: 'verified', requiredContextTokens: 4096 },
        candidate: { target: targetARev6, status: 'verified', requiredContextTokens: 4096 },
      },
    ]);
    expect(delta.summary.regressed).toBe(1);
    expect(delta.summary.verified).toBe(1);
    expect(delta.candidate.satisfied).toBe(false);
  });

  it('flags conflicting duplicate receipts in candidate as missing regressions rather than pooling', () => {
    const baseline = makeBatch();
    const candidate = makeBatch({
      observations: [
        {
          target: targetAV1,
          structuredOutput: { observed: true },
          toolCall: { completed: true, callId: 'call-1', resultCallId: 'call-1' },
          acceptedContextTokens: 16384,
        },
        {
          target: targetAV1,
          structuredOutput: { observed: false },
          toolCall: { completed: false, callId: 'call-1', resultCallId: '' },
          acceptedContextTokens: 1024,
        },
      ],
    });

    const delta = buildProbeGapRevisionDelta({ baseline, candidate });

    expect(delta.candidate.satisfied).toBe(false);
    expect(delta.entries.every((entry) => entry.change === 'regressed')).toBe(true);
    expect(delta.entries.every((entry) => entry.targetChanged === false)).toBe(true);
    expect(delta.entries.every((entry) => entry.candidate?.status === 'missing')).toBe(true);
    expect(delta.summary.regressed).toBe(3);
  });

  it('never credits a removed requirement or removed alias as recovered and reports additions separately', () => {
    const baseline = makeBatch({
      requirements: [
        {
          alias: 'dropped-alias',
          capabilities: [],
          requiredProbeCapabilities: ['toolCalls'],
        },
        {
          alias: 'primary',
          capabilities: [],
          requiredProbeCapabilities: ['structuredOutput', 'context'],
          requiredContextTokens: 8192,
        },
      ],
      snapshot: [
        {
          alias: 'dropped-alias',
          model: targetB.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetB,
        },
        {
          alias: 'primary',
          model: targetAV1.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetAV1,
        },
      ],
      observations: [],
    });
    const candidate = makeBatch({
      requirements: [
        {
          alias: 'primary',
          capabilities: [],
          requiredProbeCapabilities: ['toolCalls', 'context'],
          requiredContextTokens: 16384,
        },
      ],
      snapshot: [
        {
          alias: 'primary',
          model: targetAV1.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetAV1,
        },
      ],
      observations: [
        {
          target: targetAV1,
          toolCall: { completed: true, callId: 'c1', resultCallId: 'c1' },
          acceptedContextTokens: 8192,
        },
      ],
    });

    const delta = buildProbeGapRevisionDelta({ baseline, candidate });

    expect(delta.entries).toEqual([
      {
        alias: 'dropped-alias',
        capability: 'toolCalls',
        change: 'requirementRemoved',
        targetChanged: false,
        contextLimitChanged: false,
        baseline: { target: targetB, status: 'missing' },
        candidate: null,
      },
      {
        alias: 'primary',
        capability: 'structuredOutput',
        change: 'requirementRemoved',
        targetChanged: false,
        contextLimitChanged: false,
        baseline: { target: targetAV1, status: 'missing' },
        candidate: null,
      },
      {
        alias: 'primary',
        capability: 'toolCalls',
        change: 'requirementAdded',
        targetChanged: false,
        contextLimitChanged: false,
        baseline: null,
        candidate: { target: targetAV1, status: 'verified' },
      },
      {
        alias: 'primary',
        capability: 'context',
        change: 'persistentGap',
        targetChanged: false,
        contextLimitChanged: true,
        baseline: { target: targetAV1, status: 'missing', requiredContextTokens: 8192 },
        candidate: { target: targetAV1, status: 'insufficient', requiredContextTokens: 16384 },
      },
    ]);
    expect(delta.summary).toEqual({
      regressed: 0,
      recovered: 0,
      persistentGap: 1,
      verified: 0,
      requirementAdded: 1,
      requirementRemoved: 2,
      targetChanged: 0,
      contextLimitChanged: 1,
    });
  });

  it('produces identical entries and summary for shuffled routes and observations', () => {
    const reqA = {
      alias: 'alpha',
      capabilities: [] as const,
      requiredProbeCapabilities: ['context', 'structuredOutput'] as const,
      requiredContextTokens: 4096,
    };
    const reqZ = {
      alias: 'zeta',
      capabilities: [] as const,
      requiredProbeCapabilities: ['toolCalls'] as const,
    };
    const snapA1 = {
      alias: 'alpha',
      model: targetAV1.modelId,
      capabilities: { streaming: true, structuredOutput: true },
      target: targetAV1,
    };
    const snapZ1 = {
      alias: 'zeta',
      model: targetB.modelId,
      capabilities: { streaming: true, structuredOutput: true },
      target: targetB,
    };
    const obsA1 = {
      target: targetAV1,
      structuredOutput: { observed: true },
      acceptedContextTokens: 4096,
    };
    const obsZ1 = {
      target: targetB,
      toolCall: { completed: false, callId: 'a', resultCallId: 'b' },
    };

    const snapA2 = { ...snapA1, target: targetARev6 };
    const obsA2 = {
      target: targetARev6,
      structuredOutput: { observed: true },
      acceptedContextTokens: 2048,
    };
    const obsZ2 = {
      target: targetB,
      toolCall: { completed: true, callId: 'z', resultCallId: 'z' },
    };

    const forward = buildProbeGapRevisionDelta({
      baseline: {
        tenantId: TENANT_A,
        requirements: [reqA, reqZ],
        snapshot: [snapA1, snapZ1],
        observations: [obsA1, obsZ1],
      },
      candidate: {
        tenantId: TENANT_A,
        requirements: [reqA, reqZ],
        snapshot: [snapA2, snapZ1],
        observations: [obsA2, obsZ2],
      },
    });
    const shuffled = buildProbeGapRevisionDelta({
      baseline: {
        tenantId: TENANT_A,
        requirements: [reqZ, reqA],
        snapshot: [snapZ1, snapA1],
        observations: [obsZ1, obsA1],
      },
      candidate: {
        tenantId: TENANT_A,
        requirements: [reqZ, reqA],
        snapshot: [snapZ1, snapA2],
        observations: [obsZ2, obsA2],
      },
    });

    expect(shuffled.entries).toEqual(forward.entries);
    expect(shuffled.summary).toEqual(forward.summary);
  });

  it('rejects tenant mismatch and propagates underlying validation errors', () => {
    const baseline = makeBatch({ tenantId: TENANT_A });
    const otherTenant = makeBatch({ tenantId: TENANT_B });

    expect(() => buildProbeGapRevisionDelta({ baseline, candidate: otherTenant })).toThrow(
      TypeError,
    );

    expect(() =>
      buildProbeGapRevisionDelta({
        baseline: makeBatch({ tenantId: 'not-a-uuid' }),
        candidate: baseline,
      }),
    ).toThrow();
  });

  it('handles empty requirements vacuously and does not mutate caller inputs', () => {
    const empty: ProbeRequirementBatchInput = {
      tenantId: TENANT_A,
      requirements: [],
      snapshot: [],
      observations: [],
    };
    const before = structuredClone(empty);

    const delta: ProbeGapRevisionDelta = buildProbeGapRevisionDelta({
      baseline: empty,
      candidate: empty,
    });

    expect(delta.entries).toEqual([]);
    expect(delta.summary).toEqual({
      regressed: 0,
      recovered: 0,
      persistentGap: 0,
      verified: 0,
      requirementAdded: 0,
      requirementRemoved: 0,
      targetChanged: 0,
      contextLimitChanged: 0,
    });
    expect(delta.baseline.satisfied).toBe(true);
    expect(delta.candidate.satisfied).toBe(true);
    expect(empty).toEqual(before);
    expectDeeplyFrozen(delta);
  });
});
