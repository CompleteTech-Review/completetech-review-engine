import { describe, expect, it } from 'vitest';
import { validateProbeRequirementBatch } from '../src/probe-requirement-batch.js';

const initialTarget = {
  modelId: 'shared-model',
  modelVersion: 3,
  connectionId: 'shared-connection',
  connectionVersion: 7,
} as const;
const refreshedConnectionTarget = { ...initialTarget, connectionVersion: 8 } as const;
const refreshedModelTarget = { ...refreshedConnectionTarget, modelVersion: 4 } as const;
type Target = {
  readonly modelId: string;
  readonly modelVersion: number;
  readonly connectionId: string;
  readonly connectionVersion: number;
};
const requirements = [
  {
    alias: 'alpha',
    capabilities: [],
    requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'] as const,
    requiredContextTokens: 8192,
  },
  {
    alias: 'beta',
    capabilities: [],
    requiredProbeCapabilities: ['toolCalls', 'context'] as const,
    requiredContextTokens: 4096,
  },
];
const snapshot = (alphaTarget: Target = initialTarget) => [
  {
    alias: 'alpha',
    model: initialTarget.modelId,
    capabilities: { streaming: true, structuredOutput: true },
    target: alphaTarget,
  },
  {
    alias: 'beta',
    model: initialTarget.modelId,
    capabilities: { streaming: true, structuredOutput: true },
    target: initialTarget,
  },
];
const observation = (target: Target, acceptedContextTokens = 8192, callId = 'tool-alpha') => ({
  target,
  structuredOutput: { observed: true },
  toolCall: { completed: true, callId, resultCallId: callId },
  acceptedContextTokens,
});

describe('probe revision replay', () => {
  it('invalidates only the changed alias and restores only fresh, satisfied evidence', () => {
    const originalEvidence = observation(initialTarget);
    const initial = validateProbeRequirementBatch({
      tenantId: '00000000-0000-4000-8000-000000000001',
      requirements,
      snapshot: snapshot(),
      observations: [originalEvidence],
    });
    expect(initial.satisfied).toBe(true);
    expect(initial.routes.map((route) => route.checks.map((check) => check.status))).toEqual([
      ['verified', 'verified', 'verified'],
      ['verified', 'verified'],
    ]);

    const connectionRotated = validateProbeRequirementBatch({
      tenantId: '00000000-0000-4000-8000-000000000001',
      requirements,
      snapshot: snapshot(refreshedConnectionTarget),
      observations: [originalEvidence],
    });
    expect(connectionRotated.satisfied).toBe(false);
    expect(
      connectionRotated.routes.map((route) => route.checks.map((check) => check.status)),
    ).toEqual([
      ['missing', 'missing', 'missing'],
      ['verified', 'verified'],
    ]);

    const partialConnectionRefresh = validateProbeRequirementBatch({
      tenantId: '00000000-0000-4000-8000-000000000001',
      requirements,
      snapshot: snapshot(refreshedConnectionTarget),
      observations: [originalEvidence, observation(refreshedConnectionTarget, 8191, 'new-call')],
    });
    expect(partialConnectionRefresh.satisfied).toBe(false);
    expect(
      partialConnectionRefresh.routes.map((route) => route.checks.map((check) => check.status)),
    ).toEqual([
      ['verified', 'verified', 'insufficient'],
      ['verified', 'verified'],
    ]);

    const mismatchedToolResult = validateProbeRequirementBatch({
      tenantId: '00000000-0000-4000-8000-000000000001',
      requirements,
      snapshot: snapshot(refreshedConnectionTarget),
      observations: [
        originalEvidence,
        {
          ...observation(refreshedConnectionTarget),
          toolCall: { completed: true, callId: 'new-call', resultCallId: 'other-call' },
        },
      ],
    });
    expect(
      mismatchedToolResult.routes.map((route) => route.checks.map((check) => check.status)),
    ).toEqual([
      ['verified', 'insufficient', 'verified'],
      ['verified', 'verified'],
    ]);

    const modelRotated = validateProbeRequirementBatch({
      tenantId: '00000000-0000-4000-8000-000000000001',
      requirements,
      snapshot: snapshot(refreshedModelTarget),
      observations: [originalEvidence, observation(refreshedConnectionTarget)],
    });
    expect(modelRotated.satisfied).toBe(false);
    expect(modelRotated.routes.map((route) => route.checks.map((check) => check.status))).toEqual([
      ['missing', 'missing', 'missing'],
      ['verified', 'verified'],
    ]);

    const freshModelEvidence = validateProbeRequirementBatch({
      tenantId: '00000000-0000-4000-8000-000000000001',
      requirements,
      snapshot: snapshot(refreshedModelTarget),
      observations: [
        originalEvidence,
        observation(refreshedConnectionTarget),
        {
          ...observation(refreshedModelTarget, 8191),
          toolCall: { completed: true, callId: 'final-call', resultCallId: 'wrong-result' },
        },
      ],
    });
    expect(freshModelEvidence.satisfied).toBe(false);
    expect(
      freshModelEvidence.routes.map((route) => route.checks.map((check) => check.status)),
    ).toEqual([
      ['verified', 'insufficient', 'insufficient'],
      ['verified', 'verified'],
    ]);

    const fullyRefreshed = validateProbeRequirementBatch({
      tenantId: '00000000-0000-4000-8000-000000000001',
      requirements,
      snapshot: snapshot(refreshedModelTarget),
      observations: [
        originalEvidence,
        observation(refreshedConnectionTarget),
        observation(refreshedModelTarget),
      ],
    });
    expect(fullyRefreshed.satisfied).toBe(true);
    expect(fullyRefreshed.routes.map((route) => route.checks.map((check) => check.status))).toEqual(
      [
        ['verified', 'verified', 'verified'],
        ['verified', 'verified'],
      ],
    );
  });
});
