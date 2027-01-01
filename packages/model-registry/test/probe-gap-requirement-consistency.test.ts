import { describe, expect, it } from 'vitest';
import { buildProbeGapInventory } from '../src/probe-gap-inventory.js';
import {
  validateProbeRequirementBatch,
  type ProbeRequirementBatchInput,
} from '../src/probe-requirement-batch.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';

const sharedTarget = {
  modelId: 'model-a',
  modelVersion: 2,
  connectionId: 'connection-a',
  connectionVersion: 5,
} as const;

type RequirementEntry = ProbeRequirementBatchInput['requirements'][number];

function expectDeeplyFrozen(value: unknown): void {
  if (typeof value !== 'object' || value === null) return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const child of Object.values(value)) {
    expectDeeplyFrozen(child);
  }
}

function makeSnapshot(aliases: readonly string[]): ProbeRequirementBatchInput['snapshot'] {
  return aliases.map((alias) => ({
    alias,
    model: sharedTarget.modelId,
    capabilities: { streaming: true, structuredOutput: true },
    target: sharedTarget,
  }));
}

function makeBaseRequirements(): RequirementEntry[] {
  return [
    {
      alias: 'short-context',
      capabilities: [],
      requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
      requiredContextTokens: 4096,
    },
    {
      alias: 'long-context',
      capabilities: [],
      requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
      requiredContextTokens: 32768,
    },
  ];
}

function makeStaticInput(
  requirements: readonly RequirementEntry[],
  observations: ProbeRequirementBatchInput['observations'],
): ProbeRequirementBatchInput {
  return {
    tenantId: TENANT_ID,
    requirements: requirements.map((entry) => ({
      alias: entry.alias,
      capabilities: [...entry.capabilities],
      requiredProbeCapabilities: [...entry.requiredProbeCapabilities],
      ...(entry.requiredContextTokens === undefined
        ? {}
        : { requiredContextTokens: entry.requiredContextTokens }),
    })),
    snapshot: makeSnapshot(requirements.map((entry) => entry.alias)),
    observations,
  };
}

describe('buildProbeGapInventory requirement consistency', () => {
  it('uses the validated snapshot when the requirements array is replaced on a second read', () => {
    const original = makeBaseRequirements();
    const replaced: RequirementEntry[] = [
      {
        alias: 'short-context',
        capabilities: [],
        requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
        requiredContextTokens: 999999,
      },
      {
        alias: 'long-context',
        capabilities: [],
        requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
        requiredContextTokens: 1024,
      },
    ];
    const observations: ProbeRequirementBatchInput['observations'] = [
      {
        target: sharedTarget,
        structuredOutput: { observed: false },
        toolCall: { completed: true, callId: 'call-1', resultCallId: 'call-2' },
        acceptedContextTokens: 8192,
      },
    ];
    const expectedValidation = validateProbeRequirementBatch(
      makeStaticInput(original, observations),
    );

    let requirementsReads = 0;
    const input: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      get requirements() {
        requirementsReads += 1;
        return requirementsReads === 1 ? original : replaced;
      },
      snapshot: makeSnapshot(['short-context', 'long-context']),
      observations,
    };

    const inventory = buildProbeGapInventory(input);

    expect(requirementsReads).toBe(1);
    expect(inventory.satisfied).toBe(false);
    expect(inventory.validation).toEqual(expectedValidation);
    expect(
      inventory.validation.routes.find((route) => route.alias === 'short-context')?.checks,
    ).toEqual([
      { capability: 'structuredOutput', status: 'insufficient' },
      { capability: 'toolCalls', status: 'insufficient' },
      { capability: 'context', status: 'verified' },
    ]);
    expect(
      inventory.validation.routes.find((route) => route.alias === 'long-context')?.checks,
    ).toEqual([
      { capability: 'structuredOutput', status: 'insufficient' },
      { capability: 'toolCalls', status: 'insufficient' },
      { capability: 'context', status: 'insufficient' },
    ]);
    expect(inventory.targets).toEqual([
      {
        target: sharedTarget,
        missing: [],
        insufficient: [
          {
            capability: 'structuredOutput',
            requests: [{ alias: 'long-context' }, { alias: 'short-context' }],
          },
          {
            capability: 'toolCalls',
            requests: [{ alias: 'long-context' }, { alias: 'short-context' }],
          },
          {
            capability: 'context',
            requests: [{ alias: 'long-context', requiredContextTokens: 32768 }],
          },
        ],
      },
    ]);
    expectDeeplyFrozen(inventory);
  });

  it('uses the validated snapshot when alias and token limit accessors change between reads', () => {
    const observations: ProbeRequirementBatchInput['observations'] = [
      {
        target: sharedTarget,
        structuredOutput: { observed: false },
        acceptedContextTokens: 8192,
      },
    ];
    const expectedValidation = validateProbeRequirementBatch(
      makeStaticInput(makeBaseRequirements(), observations),
    );

    let shortTokensReads = 0;
    let longTokensReads = 0;
    let longAliasReads = 0;

    const input: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [
        {
          alias: 'short-context',
          capabilities: [],
          requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
          get requiredContextTokens() {
            shortTokensReads += 1;
            return shortTokensReads === 1 ? 4096 : 65536;
          },
        },
        {
          get alias() {
            longAliasReads += 1;
            return longAliasReads === 1 ? 'long-context' : 'short-context';
          },
          capabilities: [],
          requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
          get requiredContextTokens() {
            longTokensReads += 1;
            return longTokensReads === 1 ? 32768 : 2048;
          },
        },
      ],
      snapshot: makeSnapshot(['short-context', 'long-context']),
      observations,
    };

    const inventory = buildProbeGapInventory(input);

    expect(shortTokensReads).toBe(1);
    expect(longTokensReads).toBe(1);
    expect(longAliasReads).toBe(1);
    expect(inventory.satisfied).toBe(false);
    expect(inventory.validation).toEqual(expectedValidation);
    expect(inventory.targets).toEqual([
      {
        target: sharedTarget,
        missing: [
          {
            capability: 'toolCalls',
            requests: [{ alias: 'long-context' }, { alias: 'short-context' }],
          },
        ],
        insufficient: [
          {
            capability: 'structuredOutput',
            requests: [{ alias: 'long-context' }, { alias: 'short-context' }],
          },
          {
            capability: 'context',
            requests: [{ alias: 'long-context', requiredContextTokens: 32768 }],
          },
        ],
      },
    ]);
    expectDeeplyFrozen(inventory);
  });

  it('preserves validated context thresholds for missing observations under mutation', () => {
    const original = makeBaseRequirements();
    const expectedValidation = validateProbeRequirementBatch(makeStaticInput(original, []));

    let requirementsReads = 0;
    let longTokensReads = 0;

    const input: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      get requirements(): readonly RequirementEntry[] {
        requirementsReads += 1;
        if (requirementsReads > 1) {
          return [
            {
              alias: 'short-context',
              capabilities: [],
              requiredProbeCapabilities: ['context'],
              requiredContextTokens: 1,
            },
          ];
        }
        return [
          original[0]!,
          {
            alias: 'long-context',
            capabilities: [],
            requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
            get requiredContextTokens() {
              longTokensReads += 1;
              return longTokensReads === 1 ? 32768 : 1024;
            },
          },
        ];
      },
      snapshot: makeSnapshot(['short-context', 'long-context']),
      observations: [],
    };

    const inventory = buildProbeGapInventory(input);

    expect(requirementsReads).toBe(1);
    expect(longTokensReads).toBe(1);
    expect(inventory.satisfied).toBe(false);
    expect(inventory.validation).toEqual(expectedValidation);
    expect(inventory.targets).toEqual([
      {
        target: sharedTarget,
        missing: [
          {
            capability: 'structuredOutput',
            requests: [{ alias: 'long-context' }, { alias: 'short-context' }],
          },
          {
            capability: 'toolCalls',
            requests: [{ alias: 'long-context' }, { alias: 'short-context' }],
          },
          {
            capability: 'context',
            requests: [
              { alias: 'long-context', requiredContextTokens: 32768 },
              { alias: 'short-context', requiredContextTokens: 4096 },
            ],
          },
        ],
        insufficient: [],
      },
    ]);
    expectDeeplyFrozen(inventory);
  });

  it('preserves validated context thresholds for conflicting duplicate receipts under mutation', () => {
    const original = makeBaseRequirements();
    const observations: ProbeRequirementBatchInput['observations'] = [
      {
        target: sharedTarget,
        structuredOutput: { observed: true },
        toolCall: { completed: true, callId: 'call-1', resultCallId: 'call-1' },
        acceptedContextTokens: 8192,
      },
      {
        target: sharedTarget,
        structuredOutput: { observed: false },
        toolCall: { completed: false, callId: 'call-1', resultCallId: '' },
        acceptedContextTokens: 65536,
      },
    ];
    const expectedValidation = validateProbeRequirementBatch(
      makeStaticInput(original, observations),
    );

    let requirementsReads = 0;
    let shortTokensReads = 0;
    let longTokensReads = 0;

    const input: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      get requirements(): readonly RequirementEntry[] {
        requirementsReads += 1;
        if (requirementsReads > 1) {
          return [];
        }
        return [
          {
            alias: 'short-context',
            capabilities: [],
            requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
            get requiredContextTokens() {
              shortTokensReads += 1;
              return shortTokensReads === 1 ? 4096 : 128000;
            },
          },
          {
            alias: 'long-context',
            capabilities: [],
            requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
            get requiredContextTokens() {
              longTokensReads += 1;
              return longTokensReads === 1 ? 32768 : 512;
            },
          },
        ];
      },
      snapshot: makeSnapshot(['short-context', 'long-context']),
      observations,
    };

    const inventory = buildProbeGapInventory(input);

    expect(requirementsReads).toBe(1);
    expect(shortTokensReads).toBe(1);
    expect(longTokensReads).toBe(1);
    expect(inventory.satisfied).toBe(false);
    expect(inventory.validation).toEqual(expectedValidation);
    expect(inventory.targets).toEqual([
      {
        target: sharedTarget,
        missing: [
          {
            capability: 'structuredOutput',
            requests: [{ alias: 'long-context' }, { alias: 'short-context' }],
          },
          {
            capability: 'toolCalls',
            requests: [{ alias: 'long-context' }, { alias: 'short-context' }],
          },
          {
            capability: 'context',
            requests: [
              { alias: 'long-context', requiredContextTokens: 32768 },
              { alias: 'short-context', requiredContextTokens: 4096 },
            ],
          },
        ],
        insufficient: [],
      },
    ]);
    expectDeeplyFrozen(inventory);
  });
});
