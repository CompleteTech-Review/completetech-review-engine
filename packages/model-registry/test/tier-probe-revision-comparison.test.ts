import { describe, expect, it } from 'vitest';
import { buildProbeGapInventory } from '../src/probe-gap-inventory.js';
import {
  validateProbeRequirementBatch,
  type ProbeRequirementBatchInput,
} from '../src/probe-requirement-batch.js';
import {
  compareTierProbeRevisions,
  type TierProbeRevisionComparison,
} from '../src/tier-probe-revision-comparison.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_TENANT_ID = '00000000-0000-4000-8000-000000000002';

const targetA = {
  modelId: 'model-a',
  modelVersion: 2,
  connectionId: 'connection-a',
  connectionVersion: 5,
} as const;

const targetAConn6 = {
  ...targetA,
  connectionVersion: 6,
} as const;

const targetB = {
  modelId: 'model-b',
  modelVersion: 1,
  connectionId: 'connection-b',
  connectionVersion: 3,
} as const;

function expectDeeplyFrozen(value: unknown): void {
  if (typeof value !== 'object' || value === null) return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const child of Object.values(value)) {
    expectDeeplyFrozen(child);
  }
}

function baseTwoAliasInput(): ProbeRequirementBatchInput {
  return {
    tenantId: TENANT_ID,
    requirements: [
      {
        alias: 'short-alias',
        capabilities: ['streaming'],
        requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
        requiredContextTokens: 4096,
      },
      {
        alias: 'long-alias',
        capabilities: ['streaming'],
        requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
        requiredContextTokens: 16384,
      },
    ],
    snapshot: [
      {
        alias: 'short-alias',
        model: targetA.modelId,
        capabilities: { streaming: true, structuredOutput: true },
        target: targetA,
      },
      {
        alias: 'long-alias',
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

describe('compareTierProbeRevisions', () => {
  it('distinguishes two aliases sharing one target at different context thresholds', () => {
    const before = baseTwoAliasInput();
    const after: ProbeRequirementBatchInput = {
      ...before,
      observations: [
        {
          target: targetA,
          structuredOutput: { observed: true },
          toolCall: { completed: true, callId: 'call-2', resultCallId: 'call-2' },
          acceptedContextTokens: 8192,
        },
      ],
    };

    const result = compareTierProbeRevisions({ before, after });

    expect(result.tenantId).toBe(TENANT_ID);
    expect(result.satisfied).toBe(false);
    expect(result.before).toEqual(buildProbeGapInventory(before));
    expect(result.after).toEqual(buildProbeGapInventory(after));
    expect(result.after.validation).toEqual(validateProbeRequirementBatch(after));

    expect(result.stillInsufficient).toEqual([
      {
        target: targetA,
        alias: 'long-alias',
        capability: 'context',
        requiredContextTokens: 16384,
        beforeStatus: 'insufficient',
        afterStatus: 'insufficient',
        transition: 'stillInsufficient',
      },
    ]);
    expect(result.unresolved).toEqual(result.stillInsufficient);
    expect(result.newlyMissing).toEqual([]);
    expect(result.stillMissing).toEqual([]);
    expect(result.newlyInsufficient).toEqual([]);
    expect(result.nowVerified).toEqual([]);
    expect(result.removedOrRetargeted).toEqual([]);
    expect(result.introducedVerified).toEqual([]);

    const shortContext = result.entries.find(
      (entry) => entry.alias === 'short-alias' && entry.capability === 'context',
    );
    expect(shortContext).toEqual({
      target: targetA,
      alias: 'short-alias',
      capability: 'context',
      requiredContextTokens: 4096,
      beforeStatus: 'verified',
      afterStatus: 'verified',
      transition: 'stillVerified',
    });

    expectDeeplyFrozen(result);
  });

  it('tracks nowVerified, stillInsufficient, newlyInsufficient, and tool-call failure on the same target', () => {
    const before: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [
        {
          alias: 'primary',
          capabilities: ['streaming'],
          requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
          requiredContextTokens: 16384,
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
          structuredOutput: { observed: false },
          toolCall: { completed: true, callId: 'call-1', resultCallId: 'call-1' },
          acceptedContextTokens: 4096,
        },
      ],
    };

    const after: ProbeRequirementBatchInput = {
      ...before,
      observations: [
        {
          target: targetA,
          structuredOutput: { observed: true },
          toolCall: { completed: true, callId: 'call-2', resultCallId: 'mismatch' },
          acceptedContextTokens: 8192,
        },
      ],
    };

    const result = compareTierProbeRevisions({ before, after });

    expect(result.satisfied).toBe(false);
    expect(result.nowVerified).toEqual([
      {
        target: targetA,
        alias: 'primary',
        capability: 'structuredOutput',
        beforeStatus: 'insufficient',
        afterStatus: 'verified',
        transition: 'nowVerified',
      },
    ]);
    expect(result.newlyInsufficient).toEqual([
      {
        target: targetA,
        alias: 'primary',
        capability: 'toolCalls',
        beforeStatus: 'verified',
        afterStatus: 'insufficient',
        transition: 'newlyInsufficient',
      },
    ]);
    expect(result.stillInsufficient).toEqual([
      {
        target: targetA,
        alias: 'primary',
        capability: 'context',
        requiredContextTokens: 16384,
        beforeStatus: 'insufficient',
        afterStatus: 'insufficient',
        transition: 'stillInsufficient',
      },
    ]);
    expect(result.unresolved).toEqual([...result.newlyInsufficient, ...result.stillInsufficient]);
    expect(JSON.stringify(result)).not.toContain('call-1');
    expect(JSON.stringify(result)).not.toContain('call-2');
    expect(JSON.stringify(result)).not.toContain('mismatch');
  });

  it('never treats a changed connection version or retargeted alias as a repaired capability', () => {
    const before: ProbeRequirementBatchInput = {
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
          structuredOutput: { observed: false },
          toolCall: { completed: false, callId: 'c1', resultCallId: 'c1' },
          acceptedContextTokens: 4096,
        },
      ],
    };

    const after: ProbeRequirementBatchInput = {
      ...before,
      snapshot: [
        {
          alias: 'primary',
          model: targetAConn6.modelId,
          capabilities: { streaming: true, structuredOutput: true },
          target: targetAConn6,
        },
      ],
      observations: [
        {
          target: targetAConn6,
          structuredOutput: { observed: true },
          toolCall: { completed: true, callId: 'c2', resultCallId: 'c2' },
          acceptedContextTokens: 16384,
        },
      ],
    };

    const result = compareTierProbeRevisions({ before, after });

    expect(result.satisfied).toBe(true);
    expect(result.nowVerified).toEqual([]);
    expect(result.removedOrRetargeted).toEqual([
      {
        target: targetA,
        alias: 'primary',
        capability: 'structuredOutput',
        beforeStatus: 'insufficient',
        afterStatus: null,
        transition: 'removedOrRetargeted',
      },
      {
        target: targetA,
        alias: 'primary',
        capability: 'toolCalls',
        beforeStatus: 'insufficient',
        afterStatus: null,
        transition: 'removedOrRetargeted',
      },
      {
        target: targetA,
        alias: 'primary',
        capability: 'context',
        requiredContextTokens: 8192,
        beforeStatus: 'insufficient',
        afterStatus: null,
        transition: 'removedOrRetargeted',
      },
    ]);
    expect(result.introducedVerified).toEqual([
      {
        target: targetAConn6,
        alias: 'primary',
        capability: 'structuredOutput',
        beforeStatus: null,
        afterStatus: 'verified',
        transition: 'introducedVerified',
      },
      {
        target: targetAConn6,
        alias: 'primary',
        capability: 'toolCalls',
        beforeStatus: null,
        afterStatus: 'verified',
        transition: 'introducedVerified',
      },
      {
        target: targetAConn6,
        alias: 'primary',
        capability: 'context',
        requiredContextTokens: 8192,
        beforeStatus: null,
        afterStatus: 'verified',
        transition: 'introducedVerified',
      },
    ]);
    expect(result.unresolved).toEqual([]);
  });

  it('marks conflicting duplicate receipts after refresh as newlyMissing instead of verified', () => {
    const before = baseTwoAliasInput();
    const after: ProbeRequirementBatchInput = {
      ...before,
      observations: [
        {
          target: targetA,
          structuredOutput: { observed: true },
          toolCall: { completed: true, callId: 'c-ok', resultCallId: 'c-ok' },
          acceptedContextTokens: 32768,
        },
        {
          target: targetA,
          structuredOutput: { observed: false },
          toolCall: { completed: false, callId: 'c-bad', resultCallId: '' },
          acceptedContextTokens: 1024,
        },
      ],
    };

    const result = compareTierProbeRevisions({ before, after });

    expect(result.satisfied).toBe(false);
    expect(result.nowVerified).toEqual([]);
    expect(result.newlyMissing).toEqual([
      {
        target: targetA,
        alias: 'long-alias',
        capability: 'structuredOutput',
        beforeStatus: 'verified',
        afterStatus: 'missing',
        transition: 'newlyMissing',
      },
      {
        target: targetA,
        alias: 'long-alias',
        capability: 'toolCalls',
        beforeStatus: 'verified',
        afterStatus: 'missing',
        transition: 'newlyMissing',
      },
      {
        target: targetA,
        alias: 'long-alias',
        capability: 'context',
        requiredContextTokens: 16384,
        beforeStatus: 'insufficient',
        afterStatus: 'missing',
        transition: 'newlyMissing',
      },
      {
        target: targetA,
        alias: 'short-alias',
        capability: 'structuredOutput',
        beforeStatus: 'verified',
        afterStatus: 'missing',
        transition: 'newlyMissing',
      },
      {
        target: targetA,
        alias: 'short-alias',
        capability: 'toolCalls',
        beforeStatus: 'verified',
        afterStatus: 'missing',
        transition: 'newlyMissing',
      },
      {
        target: targetA,
        alias: 'short-alias',
        capability: 'context',
        requiredContextTokens: 4096,
        beforeStatus: 'verified',
        afterStatus: 'missing',
        transition: 'newlyMissing',
      },
    ]);
    expect(result.unresolved).toEqual(result.newlyMissing);
  });

  it('produces identical comparison results under input permutations', () => {
    const req1 = {
      alias: 'z-alias',
      capabilities: ['streaming', 'structuredOutput'] as const,
      requiredProbeCapabilities: ['context', 'toolCalls'] as const,
      requiredContextTokens: 12000,
    };
    const req2 = {
      alias: 'a-alias',
      capabilities: ['structuredOutput', 'streaming'] as const,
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

    const forwardBefore: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [req1, req2, req3],
      snapshot: [snap1, snap2, snap3],
      observations: [
        { target: targetA, acceptedContextTokens: 8192 },
        { target: targetB, toolCall: { completed: false, callId: 'b1', resultCallId: 'b1' } },
      ],
    };
    const forwardAfter: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [req1, req2, req3],
      snapshot: [snap1, snap2, snap3],
      observations: [
        {
          target: targetA,
          structuredOutput: { observed: true },
          acceptedContextTokens: 12000,
        },
        {
          target: targetB,
          toolCall: { completed: true, callId: 'b2', resultCallId: 'b2' },
        },
      ],
    };

    const permutedBefore: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [
        req3,
        {
          ...req2,
          capabilities: ['streaming', 'structuredOutput'],
          requiredProbeCapabilities: ['context', 'structuredOutput'],
        },
        {
          ...req1,
          capabilities: ['structuredOutput', 'streaming'],
          requiredProbeCapabilities: ['toolCalls', 'context'],
        },
      ],
      snapshot: [snap3, snap1, snap2],
      observations: [...forwardBefore.observations].reverse(),
    };
    const permutedAfter: ProbeRequirementBatchInput = {
      tenantId: TENANT_ID,
      requirements: [
        req3,
        {
          ...req2,
          capabilities: ['streaming', 'structuredOutput'],
          requiredProbeCapabilities: ['context', 'structuredOutput'],
        },
        {
          ...req1,
          capabilities: ['structuredOutput', 'streaming'],
          requiredProbeCapabilities: ['toolCalls', 'context'],
        },
      ],
      snapshot: [snap2, snap3, snap1],
      observations: [...forwardAfter.observations].reverse(),
    };

    const forwardResult: TierProbeRevisionComparison = compareTierProbeRevisions({
      before: forwardBefore,
      after: forwardAfter,
    });
    const permutedResult: TierProbeRevisionComparison = compareTierProbeRevisions({
      before: permutedBefore,
      after: permutedAfter,
    });

    expect(permutedResult.satisfied).toBe(forwardResult.satisfied);
    expect(permutedResult.entries).toEqual(forwardResult.entries);
    expect(permutedResult.newlyMissing).toEqual(forwardResult.newlyMissing);
    expect(permutedResult.stillMissing).toEqual(forwardResult.stillMissing);
    expect(permutedResult.newlyInsufficient).toEqual(forwardResult.newlyInsufficient);
    expect(permutedResult.stillInsufficient).toEqual(forwardResult.stillInsufficient);
    expect(permutedResult.nowVerified).toEqual(forwardResult.nowVerified);
    expect(permutedResult.removedOrRetargeted).toEqual(forwardResult.removedOrRetargeted);
    expect(permutedResult.introducedVerified).toEqual(forwardResult.introducedVerified);
    expect(permutedResult.unresolved).toEqual(forwardResult.unresolved);
  });

  it('rejects mismatched tenants, removed or changed requirements, and propagates validation errors', () => {
    const before = baseTwoAliasInput();
    const afterSame = baseTwoAliasInput();

    expect(() =>
      compareTierProbeRevisions({
        before,
        after: { ...afterSame, tenantId: OTHER_TENANT_ID },
      }),
    ).toThrow(TypeError);

    expect(() =>
      compareTierProbeRevisions({
        before,
        after: {
          ...afterSame,
          requirements: [afterSame.requirements[0]!],
          snapshot: [afterSame.snapshot[0]!],
        },
      }),
    ).toThrow(TypeError);

    expect(() =>
      compareTierProbeRevisions({
        before,
        after: {
          ...afterSame,
          requirements: [
            { ...afterSame.requirements[0]!, requiredContextTokens: 8192 },
            afterSame.requirements[1]!,
          ],
        },
      }),
    ).toThrow(TypeError);

    // Alias removed from snapshot while still in requirements preserves validation failure.
    expect(() =>
      compareTierProbeRevisions({
        before,
        after: {
          ...afterSame,
          snapshot: [afterSame.snapshot[0]!],
        },
      }),
    ).toThrow();

    // Schema failure propagates unchanged.
    expect(() =>
      compareTierProbeRevisions({
        before: { ...before, tenantId: 'not-a-uuid' },
        after: { ...afterSame, tenantId: 'not-a-uuid' },
      }),
    ).toThrow();

    // Model route mismatch propagates unchanged.
    expect(() =>
      compareTierProbeRevisions({
        before,
        after: {
          ...afterSame,
          snapshot: [{ ...afterSame.snapshot[0]!, model: 'other-model' }, afterSame.snapshot[1]!],
        },
      }),
    ).toThrow(TypeError);
  });
});
