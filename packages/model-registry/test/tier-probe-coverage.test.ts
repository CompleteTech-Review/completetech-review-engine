import { describe, expect, it } from 'vitest';
import {
  evaluateTierProbeCoverage,
  type TierProbeConnectionBinding,
  type TierProbeCoverageInput,
} from '../src/tier-probe-coverage.js';
import { tierInventoryKey, type TierReadbackSnapshot } from '../src/tier-readback.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;

function createFixture(): TierProbeCoverageInput {
  const readback: TierReadbackSnapshot = {
    tenant: 'trusted-tenant',
    tiers: [
      {
        tier: 'deep',
        mappingId: 'deep-map',
        mappingVersion: 1,
        poolId: 'deep-pool',
        poolVersion: 1,
        members: [
          {
            modelId: 'deep-primary',
            modelVersion: 2,
            modelIdentity: 'canonical-deep-primary',
            providerFingerprint: vendorA,
          },
          {
            modelId: 'deep-fallback',
            modelVersion: 3,
            modelIdentity: 'canonical-deep-fallback',
            providerFingerprint: vendorA,
          },
        ],
      },
      {
        tier: 'fast',
        mappingId: 'fast-map',
        mappingVersion: 1,
        poolId: 'fast-pool',
        poolVersion: 1,
        members: [
          {
            modelId: 'fast-primary',
            modelVersion: 1,
            modelIdentity: 'canonical-fast-primary',
            providerFingerprint: vendorB,
          },
        ],
      },
    ],
  };

  const bindings = new Map<string, TierProbeConnectionBinding>([
    [
      tierInventoryKey('deep-primary', 2),
      {
        modelIdentity: 'canonical-deep-primary',
        providerFingerprint: vendorA,
        connectionId: 'conn-deep-a',
        connectionVersion: 4,
      },
    ],
    [
      tierInventoryKey('deep-fallback', 3),
      {
        modelIdentity: 'canonical-deep-fallback',
        providerFingerprint: vendorA,
        connectionId: 'conn-deep-b',
        connectionVersion: 6,
      },
    ],
    [
      tierInventoryKey('fast-primary', 1),
      {
        modelIdentity: 'canonical-fast-primary',
        providerFingerprint: vendorB,
        connectionId: 'conn-fast-a',
        connectionVersion: 2,
      },
    ],
  ]);

  return {
    readback,
    bindings,
    requirements: [
      {
        tier: 'deep',
        requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
        requiredContextTokens: 64_000,
      },
      {
        tier: 'fast',
        requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
        requiredContextTokens: 8_192,
      },
    ],
    observations: [
      {
        target: {
          modelId: 'deep-primary',
          modelVersion: 2,
          connectionId: 'conn-deep-a',
          connectionVersion: 4,
        },
        structuredOutput: { observed: true },
        toolCall: { completed: true, callId: 'secret-call-1', resultCallId: 'secret-call-1' },
        acceptedContextTokens: 64_000,
      },
      {
        target: {
          modelId: 'deep-fallback',
          modelVersion: 3,
          connectionId: 'conn-deep-b',
          connectionVersion: 6,
        },
        structuredOutput: { observed: true },
        toolCall: { completed: true, callId: 'secret-call-2', resultCallId: 'secret-call-2' },
        acceptedContextTokens: 65_536,
      },
      {
        target: {
          modelId: 'fast-primary',
          modelVersion: 1,
          connectionId: 'conn-fast-a',
          connectionVersion: 2,
        },
        structuredOutput: { observed: true },
        toolCall: { completed: true, callId: 'secret-call-3', resultCallId: 'secret-call-3' },
        acceptedContextTokens: 8_192,
      },
    ],
  };
}

describe('evaluateTierProbeCoverage', () => {
  it('passes when every primary and fallback meets its tier requirements', () => {
    const result = evaluateTierProbeCoverage(createFixture());
    expect(result.satisfied).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.tiers.map((tier) => tier.tier)).toEqual(['deep', 'fast']);
    expect(result.tiers[0]?.members.map((member) => member.role)).toEqual(['primary', 'fallback']);
  });

  it('prevents a capable primary from hiding a fallback with an older connection observation', () => {
    const fixture = createFixture();
    const observations = fixture.observations.map((observation) =>
      observation.target.modelId === 'deep-fallback'
        ? {
            ...observation,
            target: { ...observation.target, connectionVersion: 5 },
          }
        : observation,
    );

    const result = evaluateTierProbeCoverage({ ...fixture, observations });

    expect(result.satisfied).toBe(false);
    expect(result.tiers[0]?.satisfied).toBe(false);
    expect(result.tiers[0]?.members[0]?.checks.every((check) => check.status === 'verified')).toBe(
      true,
    );
    expect(result.tiers[0]?.members[1]?.checks.every((check) => check.status === 'missing')).toBe(
      true,
    );
    expect(result.issues).toEqual([
      {
        tier: 'deep',
        modelId: 'deep-fallback',
        modelVersion: 3,
        connectionId: 'conn-deep-b',
        connectionVersion: 6,
        capability: 'structuredOutput',
        status: 'missing',
      },
      {
        tier: 'deep',
        modelId: 'deep-fallback',
        modelVersion: 3,
        connectionId: 'conn-deep-b',
        connectionVersion: 6,
        capability: 'toolCalls',
        status: 'missing',
      },
      {
        tier: 'deep',
        modelId: 'deep-fallback',
        modelVersion: 3,
        connectionId: 'conn-deep-b',
        connectionVersion: 6,
        capability: 'context',
        status: 'missing',
      },
    ]);
  });

  it('evaluates two tiers with different required context windows independently', () => {
    const fixture = createFixture();
    const observations = fixture.observations.map((observation) =>
      observation.target.modelId === 'deep-fallback'
        ? { ...observation, acceptedContextTokens: 16_384 }
        : observation,
    );

    const result = evaluateTierProbeCoverage({ ...fixture, observations });

    expect(result.satisfied).toBe(false);
    expect(result.tiers[0]?.satisfied).toBe(false);
    expect(result.tiers[1]?.satisfied).toBe(true);
    expect(result.issues).toEqual([
      {
        tier: 'deep',
        modelId: 'deep-fallback',
        modelVersion: 3,
        connectionId: 'conn-deep-b',
        connectionVersion: 6,
        capability: 'context',
        status: 'insufficient',
      },
    ]);
  });

  it('reports mismatched tool call results as insufficient without exposing call identifiers', () => {
    const fixture = createFixture();
    const observations = fixture.observations.map((observation) =>
      observation.target.modelId === 'deep-fallback'
        ? {
            ...observation,
            toolCall: {
              completed: true,
              callId: 'internal-call-id-xyz',
              resultCallId: 'different-result-id-abc',
            },
          }
        : observation,
    );

    const result = evaluateTierProbeCoverage({ ...fixture, observations });
    const serialized = JSON.stringify(result);

    expect(result.satisfied).toBe(false);
    expect(result.issues).toEqual([
      {
        tier: 'deep',
        modelId: 'deep-fallback',
        modelVersion: 3,
        connectionId: 'conn-deep-b',
        connectionVersion: 6,
        capability: 'toolCalls',
        status: 'insufficient',
      },
    ]);
    expect(serialized).not.toContain('internal-call-id-xyz');
    expect(serialized).not.toContain('different-result-id-abc');
    expect(serialized).not.toContain('secret-call-1');
    expect(serialized).not.toContain('secret-call-3');
  });

  it('rejects missing connection bindings, missing tier requirements, and extra tier requirements', () => {
    const fixture = createFixture();

    const missingBindings = new Map(fixture.bindings);
    missingBindings.delete(tierInventoryKey('deep-fallback', 3));
    expect(() => evaluateTierProbeCoverage({ ...fixture, bindings: missingBindings })).toThrow(
      /Missing connection binding for deep-fallback@3/,
    );

    expect(() =>
      evaluateTierProbeCoverage({
        ...fixture,
        requirements: fixture.requirements.slice(0, 1),
      }),
    ).toThrow(/Missing probe requirements for tier: fast/);

    expect(() =>
      evaluateTierProbeCoverage({
        ...fixture,
        requirements: [
          ...fixture.requirements,
          {
            tier: 'unused',
            requiredProbeCapabilities: ['structuredOutput'],
          },
        ],
      }),
    ).toThrow(/Probe requirements reference missing tier: unused/);
  });

  it('produces identical results regardless of binding, requirement, and observation ordering', () => {
    const fixture = createFixture();
    const expected = evaluateTierProbeCoverage(fixture);

    const reordered: TierProbeCoverageInput = {
      readback: fixture.readback,
      bindings: new Map([...fixture.bindings.entries()].reverse()),
      requirements: [...fixture.requirements].reverse(),
      observations: [...fixture.observations].reverse(),
    };

    expect(evaluateTierProbeCoverage(reordered)).toEqual(expected);
  });

  it('rejects canonical identity or provider fingerprint drift against readback', () => {
    const fixture = createFixture();

    const driftedIdentity = new Map(fixture.bindings);
    driftedIdentity.set(tierInventoryKey('deep-fallback', 3), {
      ...fixture.bindings.get(tierInventoryKey('deep-fallback', 3))!,
      modelIdentity: 'other-canonical-identity',
    });
    expect(() => evaluateTierProbeCoverage({ ...fixture, bindings: driftedIdentity })).toThrow(
      /Canonical identity mismatch for deep-fallback@3/,
    );

    const driftedFingerprint = new Map(fixture.bindings);
    driftedFingerprint.set(tierInventoryKey('deep-fallback', 3), {
      ...fixture.bindings.get(tierInventoryKey('deep-fallback', 3))!,
      providerFingerprint: vendorB,
    });
    expect(() => evaluateTierProbeCoverage({ ...fixture, bindings: driftedFingerprint })).toThrow(
      /Provider fingerprint mismatch for deep-fallback@3/,
    );
  });

  it('treats duplicate observations for the same target as ambiguous missing evidence', () => {
    const fixture = createFixture();
    const duplicateTarget = fixture.observations[1]!.target;
    const observations = [
      fixture.observations[0]!,
      { target: duplicateTarget, structuredOutput: { observed: true } },
      {
        target: duplicateTarget,
        toolCall: { completed: true, callId: 'c-1', resultCallId: 'c-1' },
        acceptedContextTokens: 64_000,
      },
      fixture.observations[2]!,
    ];

    const result = evaluateTierProbeCoverage({ ...fixture, observations });

    expect(result.satisfied).toBe(false);
    expect(result.issues).toHaveLength(3);
    expect(result.issues.every((issue) => issue.modelId === 'deep-fallback')).toBe(true);
    expect(result.issues.every((issue) => issue.status === 'missing')).toBe(true);
  });

  it('freezes the returned result structure', () => {
    const result = evaluateTierProbeCoverage(createFixture());
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.tiers)).toBe(true);
    expect(Object.isFrozen(result.issues)).toBe(true);
    expect(Object.isFrozen(result.tiers[0]!)).toBe(true);
    expect(Object.isFrozen(result.tiers[0]!.members)).toBe(true);
    expect(Object.isFrozen(result.tiers[0]!.members[0]!)).toBe(true);
    expect(Object.isFrozen(result.tiers[0]!.members[0]!.checks)).toBe(true);
  });
});
