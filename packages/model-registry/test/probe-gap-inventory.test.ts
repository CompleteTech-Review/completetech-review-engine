import { describe, expect, it } from 'vitest';
import { buildProbeGapInventory, type ProbeGapInventory } from '../src/probe-gap-inventory.js';
import {
  validateProbeRequirementBatch,
  type ProbeRequirementBatchInput,
} from '../src/probe-requirement-batch.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';

const targetA = {
  modelId: 'model-a',
  modelVersion: 2,
  connectionId: 'connection-a',
  connectionVersion: 5,
} as const;

const targetARev6 = {
  ...targetA,
  connectionVersion: 6,
} as const;

const targetB = {
  modelId: 'model-b',
  modelVersion: 1,
  connectionId: 'connection-b',
  connectionVersion: 3,
} as const;

function satisfiedInput(): ProbeRequirementBatchInput {
  return {
    tenantId: TENANT_ID,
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
        model: targetA.modelId,
        capabilities: { streaming: true, structuredOutput: true },
        target: targetA,
      },
    ],
    observations: [
      {
        target: targetA,
        structuredOutput: { observed: true },
        toolCall: { completed: true, callId: 'call-1', resultCallId: 'call-1' },
        acceptedContextTokens: 8192,
      },
    ],
  };
}

function expectDeeplyFrozen(value: unknown): void {
  if (typeof value !== 'object' || value === null) return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const child of Object.values(value)) {
    expectDeeplyFrozen(child);
  }
}

describe('buildProbeGapInventory', () => {
  it('returns an empty gap list and authoritative result for a fully satisfied batch', () => {
    const input = satisfiedInput();
    const expectedValidation = validateProbeRequirementBatch(input);

    const inventory = buildProbeGapInventory(input);

    expect(inventory).toEqual({
      satisfied: true,
      validation: expectedValidation,
      targets: [],
    } satisfies ProbeGapInventory);
    expectDeeplyFrozen(inventory);
  });

  it('retains individual alias context limits and omits routes with smaller satisfied limits', () => {
    const input: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [
        {
          alias: 'small-route',
          capabilities: [],
          requiredProbeCapabilities: ['context'],
          requiredContextTokens: 4096,
        },
        {
          alias: 'medium-route',
          capabilities: [],
          requiredProbeCapabilities: ['context'],
          requiredContextTokens: 16384,
        },
        {
          alias: 'large-route',
          capabilities: [],
          requiredProbeCapabilities: ['context'],
          requiredContextTokens: 32768,
        },
      ],
      snapshot: [
        {
          alias: 'small-route',
          model: targetA.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetA,
        },
        {
          alias: 'medium-route',
          model: targetA.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetA,
        },
        {
          alias: 'large-route',
          model: targetA.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetA,
        },
      ],
      observations: [
        {
          target: targetA,
          acceptedContextTokens: 8192,
        },
      ],
    };

    const inventory = buildProbeGapInventory(input);

    expect(inventory.satisfied).toBe(false);
    expect(inventory.validation).toEqual(validateProbeRequirementBatch(input));
    expect(
      inventory.validation.routes.find((route) => route.alias === 'small-route')?.checks,
    ).toEqual([{ capability: 'context', status: 'verified' }]);
    expect(inventory.targets).toEqual([
      {
        target: targetA,
        missing: [],
        insufficient: [
          {
            capability: 'context',
            requests: [
              { alias: 'large-route', requiredContextTokens: 32768 },
              { alias: 'medium-route', requiredContextTokens: 16384 },
            ],
          },
        ],
      },
    ]);
  });

  it('separates missing observations from insufficient checks on the same target', () => {
    const input: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [
        {
          alias: 'alpha',
          capabilities: [],
          requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
          requiredContextTokens: 8192,
        },
        {
          alias: 'beta',
          capabilities: [],
          requiredProbeCapabilities: ['structuredOutput', 'toolCalls'],
        },
      ],
      snapshot: [
        {
          alias: 'alpha',
          model: targetA.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetA,
        },
        {
          alias: 'beta',
          model: targetA.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetA,
        },
      ],
      observations: [
        {
          target: targetA,
          structuredOutput: { observed: false },
          toolCall: { completed: true, callId: 'call-1', resultCallId: 'call-2' },
        },
      ],
    };

    const inventory = buildProbeGapInventory(input);

    expect(inventory.satisfied).toBe(false);
    expect(inventory.targets).toEqual([
      {
        target: targetA,
        missing: [
          {
            capability: 'context',
            requests: [{ alias: 'alpha', requiredContextTokens: 8192 }],
          },
        ],
        insufficient: [
          {
            capability: 'structuredOutput',
            requests: [{ alias: 'alpha' }, { alias: 'beta' }],
          },
          {
            capability: 'toolCalls',
            requests: [{ alias: 'alpha' }, { alias: 'beta' }],
          },
        ],
      },
    ]);
  });

  it('groups unrelated connection revisions separately and ignores unmatched observations', () => {
    const unrelatedTarget = { ...targetA, connectionVersion: 99 };
    const input: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [
        {
          alias: 'rev-6',
          capabilities: [],
          requiredProbeCapabilities: ['structuredOutput', 'context'],
          requiredContextTokens: 8192,
        },
        {
          alias: 'rev-5',
          capabilities: [],
          requiredProbeCapabilities: ['toolCalls'],
        },
      ],
      snapshot: [
        {
          alias: 'rev-6',
          model: targetARev6.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetARev6,
        },
        {
          alias: 'rev-5',
          model: targetA.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetA,
        },
      ],
      observations: [
        {
          target: unrelatedTarget,
          structuredOutput: { observed: true },
          toolCall: { completed: true, callId: 'c', resultCallId: 'c' },
          acceptedContextTokens: 16384,
        },
        {
          target: targetARev6,
          structuredOutput: { observed: true },
          acceptedContextTokens: 4096,
        },
      ],
    };

    const inventory = buildProbeGapInventory(input);

    expect(inventory.satisfied).toBe(false);
    expect(inventory.targets).toEqual([
      {
        target: targetA,
        missing: [
          {
            capability: 'toolCalls',
            requests: [{ alias: 'rev-5' }],
          },
        ],
        insufficient: [],
      },
      {
        target: targetARev6,
        missing: [],
        insufficient: [
          {
            capability: 'context',
            requests: [{ alias: 'rev-6', requiredContextTokens: 8192 }],
          },
        ],
      },
    ]);
  });

  it('treats conflicting duplicate receipts as missing instead of insufficient or pooled', () => {
    const input: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [
        {
          alias: 'primary',
          capabilities: [],
          requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
          requiredContextTokens: 8192,
        },
        {
          alias: 'secondary',
          capabilities: [],
          requiredProbeCapabilities: ['context'],
          requiredContextTokens: 4096,
        },
      ],
      snapshot: [
        {
          alias: 'primary',
          model: targetA.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetA,
        },
        {
          alias: 'secondary',
          model: targetA.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetA,
        },
      ],
      observations: [
        {
          target: targetA,
          structuredOutput: { observed: true },
          toolCall: { completed: true, callId: 'call-1', resultCallId: 'call-1' },
          acceptedContextTokens: 16384,
        },
        {
          target: targetA,
          structuredOutput: { observed: false },
          toolCall: { completed: false, callId: 'call-1', resultCallId: '' },
          acceptedContextTokens: 1024,
        },
      ],
    };

    const inventory = buildProbeGapInventory(input);

    expect(inventory.satisfied).toBe(false);
    expect(inventory.validation).toEqual(validateProbeRequirementBatch(input));
    expect(inventory.targets).toEqual([
      {
        target: targetA,
        missing: [
          {
            capability: 'structuredOutput',
            requests: [{ alias: 'primary' }],
          },
          {
            capability: 'toolCalls',
            requests: [{ alias: 'primary' }],
          },
          {
            capability: 'context',
            requests: [
              { alias: 'primary', requiredContextTokens: 8192 },
              { alias: 'secondary', requiredContextTokens: 4096 },
            ],
          },
        ],
        insufficient: [],
      },
    ]);
  });

  it('produces identical grouped inventory for reordered inputs', () => {
    const req1 = {
      alias: 'z-alias',
      capabilities: [] as const,
      requiredProbeCapabilities: ['context', 'toolCalls'] as const,
      requiredContextTokens: 12000,
    };
    const req2 = {
      alias: 'a-alias',
      capabilities: [] as const,
      requiredProbeCapabilities: ['structuredOutput', 'context'] as const,
      requiredContextTokens: 16000,
    };
    const req3 = {
      alias: 'm-alias',
      capabilities: [] as const,
      requiredProbeCapabilities: ['toolCalls'] as const,
    };
    const snap1 = {
      alias: 'z-alias',
      model: targetA.modelId,
      capabilities: { streaming: true, structuredOutput: true },
      target: targetA,
    };
    const snap2 = {
      alias: 'a-alias',
      model: targetA.modelId,
      capabilities: { streaming: true, structuredOutput: true },
      target: targetA,
    };
    const snap3 = {
      alias: 'm-alias',
      model: targetB.modelId,
      capabilities: { streaming: true, structuredOutput: true },
      target: targetB,
    };
    const obsA = {
      target: targetA,
      structuredOutput: { observed: false },
      acceptedContextTokens: 8192,
    };
    const obsB = {
      target: targetB,
      toolCall: { completed: true, callId: 'x', resultCallId: 'y' },
    };

    const forward: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [req1, req2, req3],
      snapshot: [snap1, snap2, snap3],
      observations: [obsA, obsB],
    };
    const reversed: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [req3, req2, req1],
      snapshot: [snap3, snap1, snap2],
      observations: [obsB, obsA],
    };

    const forwardInventory = buildProbeGapInventory(forward);
    const reversedInventory = buildProbeGapInventory(reversed);

    expect(reversedInventory.satisfied).toBe(forwardInventory.satisfied);
    expect(reversedInventory.targets).toEqual(forwardInventory.targets);
  });

  it('handles an empty requirements list vacuously', () => {
    const input: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [],
      snapshot: [],
      observations: [],
    };

    const inventory = buildProbeGapInventory(input);

    expect(inventory).toEqual({
      satisfied: true,
      validation: { satisfied: true, routes: [] },
      targets: [],
    });
  });

  it('propagates validateProbeRequirementBatch failures without producing an inventory', () => {
    const badTenant: ProbeRequirementBatchInput = {
      ...satisfiedInput(),
      tenantId: 'not-a-uuid',
    };
    expect(() => buildProbeGapInventory(badTenant)).toThrow();

    const mismatchedRoute: ProbeRequirementBatchInput = {
      ...satisfiedInput(),
      snapshot: [
        {
          ...satisfiedInput().snapshot[0]!,
          model: 'other-model',
        },
      ],
    };
    expect(() => buildProbeGapInventory(mismatchedRoute)).toThrow(TypeError);
  });

  it('does not mutate caller inputs', () => {
    const input: ProbeRequirementBatchInput = {
      ...satisfiedInput(),
      observations: [{ target: targetA, acceptedContextTokens: 1024 }],
    };
    const snapshotBefore = structuredClone(input);

    buildProbeGapInventory(input);

    expect(input).toEqual(snapshotBefore);
  });
});
