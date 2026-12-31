import { describe, expect, it } from 'vitest';
import type {
  PinnedTierCapabilityRequirement,
  TrustedPinnedTierAlias,
} from '../src/pinned-tier-capabilities.js';
import { compareTierCapabilityRepairImpact } from '../src/tier-capability-repair-impact.js';
import { tierInventoryKey, type TierReadbackSnapshot } from '../src/tier-readback.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;

interface Fixture {
  readback: TierReadbackSnapshot;
  aliases: Map<string, TrustedPinnedTierAlias>;
  requirements: readonly PinnedTierCapabilityRequirement[];
}

function makeFixture(): Fixture {
  const sharedV2 = {
    modelId: 'shared',
    modelVersion: 2,
    modelIdentity: 'shared-v2-id',
    providerFingerprint: vendorA,
  };
  const fallbackV7 = {
    modelId: 'fallback',
    modelVersion: 7,
    modelIdentity: 'fallback-v7-id',
    providerFingerprint: vendorA,
  };
  const reviewPrimaryV1 = {
    modelId: 'reviewer',
    modelVersion: 1,
    modelIdentity: 'reviewer-v1-id',
    providerFingerprint: vendorB,
  };
  const readback: TierReadbackSnapshot = {
    tenant: 'offline',
    tiers: [
      {
        tier: 'deep',
        mappingId: 'deep-map',
        mappingVersion: 1,
        poolId: 'deep-pool',
        poolVersion: 1,
        members: [sharedV2, fallbackV7],
      },
      {
        tier: 'review',
        mappingId: 'review-map',
        mappingVersion: 1,
        poolId: 'review-pool',
        poolVersion: 1,
        members: [reviewPrimaryV1, sharedV2],
      },
    ],
  };
  const aliases = new Map<string, TrustedPinnedTierAlias>([
    [
      tierInventoryKey(sharedV2.modelId, sharedV2.modelVersion),
      {
        alias: 'shared-v2',
        modelIdentity: sharedV2.modelIdentity,
        providerFingerprint: sharedV2.providerFingerprint,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ],
    [
      tierInventoryKey(fallbackV7.modelId, fallbackV7.modelVersion),
      {
        alias: 'fallback-v7',
        modelIdentity: fallbackV7.modelIdentity,
        providerFingerprint: fallbackV7.providerFingerprint,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ],
    [
      tierInventoryKey(reviewPrimaryV1.modelId, reviewPrimaryV1.modelVersion),
      {
        alias: 'reviewer-v1',
        modelIdentity: reviewPrimaryV1.modelIdentity,
        providerFingerprint: reviewPrimaryV1.providerFingerprint,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ],
  ]);
  const requirements: readonly PinnedTierCapabilityRequirement[] = [
    { tier: 'deep', capabilities: ['streaming', 'structuredOutput'] },
    { tier: 'review', capabilities: ['streaming', 'structuredOutput'] },
  ];
  return { readback, aliases, requirements };
}

describe('compareTierCapabilityRepairImpact', () => {
  it('tracks a shared model across multiple tiers and positions', () => {
    const fixture = makeFixture();
    const sharedKey = tierInventoryKey('shared', 2);
    const beforeAliases = new Map(fixture.aliases);
    beforeAliases.set(sharedKey, {
      ...beforeAliases.get(sharedKey)!,
      capabilities: { streaming: false, structuredOutput: false },
    });
    const afterAliases = new Map(fixture.aliases);
    afterAliases.set(sharedKey, {
      ...afterAliases.get(sharedKey)!,
      capabilities: { streaming: true, structuredOutput: false },
    });

    const impact = compareTierCapabilityRepairImpact({
      readback: fixture.readback,
      beforeAliases,
      afterAliases,
      requirements: fixture.requirements,
      vendorPairs: [],
    });

    expect(impact.before).toEqual({ valid: false, validationError: 'validation-failed' });
    expect(impact.after).toEqual({ valid: false, validationError: 'validation-failed' });
    expect(impact.introduced).toEqual([]);
    expect(impact.cleared).toEqual([
      {
        code: 'missing-capability',
        tier: 'deep',
        position: 'primary',
        tierInventoryKey: sharedKey,
        modelId: 'shared',
        modelVersion: 2,
        capability: 'streaming',
      },
      {
        code: 'missing-capability',
        tier: 'review',
        position: 'fallback',
        fallbackIndex: 1,
        tierInventoryKey: sharedKey,
        modelId: 'shared',
        modelVersion: 2,
        capability: 'streaming',
      },
    ]);
    expect(impact.persisting).toEqual([
      {
        code: 'missing-capability',
        tier: 'deep',
        position: 'primary',
        tierInventoryKey: sharedKey,
        modelId: 'shared',
        modelVersion: 2,
        capability: 'structuredOutput',
      },
      {
        code: 'missing-capability',
        tier: 'review',
        position: 'fallback',
        fallbackIndex: 1,
        tierInventoryKey: sharedKey,
        modelId: 'shared',
        modelVersion: 2,
        capability: 'structuredOutput',
      },
    ]);
  });

  it('tracks a fallback missing two capabilities when only one is repaired', () => {
    const fixture = makeFixture();
    const fallbackKey = tierInventoryKey('fallback', 7);
    const beforeAliases = new Map(fixture.aliases);
    beforeAliases.set(fallbackKey, {
      ...beforeAliases.get(fallbackKey)!,
      capabilities: { streaming: false, structuredOutput: false },
    });
    const afterAliases = new Map(fixture.aliases);
    afterAliases.set(fallbackKey, {
      ...afterAliases.get(fallbackKey)!,
      capabilities: { streaming: true, structuredOutput: false },
    });

    const impact = compareTierCapabilityRepairImpact({
      readback: fixture.readback,
      beforeAliases,
      afterAliases,
      requirements: fixture.requirements,
      vendorPairs: [],
    });

    expect(impact.before).toEqual({ valid: false, validationError: 'validation-failed' });
    expect(impact.after).toEqual({ valid: false, validationError: 'validation-failed' });
    expect(impact.introduced).toEqual([]);
    expect(impact.cleared).toEqual([
      {
        code: 'missing-capability',
        tier: 'deep',
        position: 'fallback',
        fallbackIndex: 1,
        tierInventoryKey: fallbackKey,
        modelId: 'fallback',
        modelVersion: 7,
        capability: 'streaming',
      },
    ]);
    expect(impact.persisting).toEqual([
      {
        code: 'missing-capability',
        tier: 'deep',
        position: 'fallback',
        fallbackIndex: 1,
        tierInventoryKey: fallbackKey,
        modelId: 'fallback',
        modelVersion: 7,
        capability: 'structuredOutput',
      },
    ]);
  });

  it('reports missing streaming as newly introduced when a missing alias is added', () => {
    const fixture = makeFixture();
    const fallbackKey = tierInventoryKey('fallback', 7);
    const beforeAliases = new Map(fixture.aliases);
    beforeAliases.delete(fallbackKey);
    const afterAliases = new Map(fixture.aliases);
    afterAliases.set(fallbackKey, {
      ...afterAliases.get(fallbackKey)!,
      capabilities: { streaming: false, structuredOutput: true },
    });

    const impact = compareTierCapabilityRepairImpact({
      readback: fixture.readback,
      beforeAliases,
      afterAliases,
      requirements: fixture.requirements,
      vendorPairs: [],
    });

    expect(impact.before).toEqual({ valid: false, validationError: 'validation-failed' });
    expect(impact.after).toEqual({ valid: false, validationError: 'validation-failed' });
    expect(impact.persisting).toEqual([]);
    expect(impact.cleared).toEqual([
      {
        code: 'missing-alias',
        tier: 'deep',
        position: 'fallback',
        fallbackIndex: 1,
        tierInventoryKey: fallbackKey,
        modelId: 'fallback',
        modelVersion: 7,
      },
    ]);
    expect(impact.introduced).toEqual([
      {
        code: 'missing-capability',
        tier: 'deep',
        position: 'fallback',
        fallbackIndex: 1,
        tierInventoryKey: fallbackKey,
        modelId: 'fallback',
        modelVersion: 7,
        capability: 'streaming',
      },
    ]);
  });

  it('preserves an unchanged independence failure even when all reported gaps clear', () => {
    const fixture = makeFixture();
    const fallbackKey = tierInventoryKey('fallback', 7);
    const beforeAliases = new Map(fixture.aliases);
    beforeAliases.set(fallbackKey, {
      ...beforeAliases.get(fallbackKey)!,
      capabilities: { streaming: false, structuredOutput: true },
    });

    const impact = compareTierCapabilityRepairImpact({
      readback: fixture.readback,
      beforeAliases,
      afterAliases: fixture.aliases,
      requirements: fixture.requirements,
      vendorPairs: [{ first: 'deep', second: 'review' }],
    });

    expect(impact.cleared).toEqual([
      {
        code: 'missing-capability',
        tier: 'deep',
        position: 'fallback',
        fallbackIndex: 1,
        tierInventoryKey: fallbackKey,
        modelId: 'fallback',
        modelVersion: 7,
        capability: 'streaming',
      },
    ]);
    expect(impact.persisting).toEqual([]);
    expect(impact.introduced).toEqual([]);
    expect(impact.before).toEqual({ valid: false, validationError: 'validation-failed' });
    expect(impact.after).toEqual({ valid: false, validationError: 'validation-failed' });
  });

  it('distinguishes exact versioned members from unrelated model versions', () => {
    const fixture = makeFixture();
    const sharedV2Key = tierInventoryKey('shared', 2);
    const sharedV3Key = tierInventoryKey('shared', 3);
    const fallbackV7Key = tierInventoryKey('fallback', 7);
    const fallbackV8Key = tierInventoryKey('fallback', 8);

    const beforeAliases = new Map(fixture.aliases);
    beforeAliases.delete(fallbackV7Key);
    beforeAliases.set(sharedV3Key, {
      alias: 'shared-v3',
      modelIdentity: 'shared-v3-id',
      providerFingerprint: vendorA,
      capabilities: { streaming: false, structuredOutput: false },
    });

    const afterAliases = new Map(fixture.aliases);
    afterAliases.delete(fallbackV7Key);
    // Adding an unrelated version must not clear fallback@7's missing-alias gap.
    afterAliases.set(fallbackV8Key, {
      alias: 'fallback-v8',
      modelIdentity: 'fallback-v8-id',
      providerFingerprint: vendorA,
      capabilities: { streaming: true, structuredOutput: true },
    });
    // Fixing an unrelated version shared@3 must not affect pinned shared@2.
    afterAliases.set(sharedV3Key, {
      alias: 'shared-v3',
      modelIdentity: 'shared-v3-id',
      providerFingerprint: vendorA,
      capabilities: { streaming: true, structuredOutput: true },
    });

    const impact = compareTierCapabilityRepairImpact({
      readback: fixture.readback,
      beforeAliases,
      afterAliases,
      requirements: fixture.requirements,
      vendorPairs: [],
    });

    expect(impact.before).toEqual({ valid: false, validationError: 'validation-failed' });
    expect(impact.after).toEqual({ valid: false, validationError: 'validation-failed' });
    expect(impact.cleared).toEqual([]);
    expect(impact.introduced).toEqual([]);
    expect(impact.persisting).toEqual([
      {
        code: 'missing-alias',
        tier: 'deep',
        position: 'fallback',
        fallbackIndex: 1,
        tierInventoryKey: fallbackV7Key,
        modelId: 'fallback',
        modelVersion: 7,
      },
    ]);

    // Confirm a valid repair of the exact pinned version clears the gap and marks after valid
    // on a readback without the cross-tier shared model independence conflict.
    const disjointReadback: TierReadbackSnapshot = {
      ...fixture.readback,
      tiers: [
        fixture.readback.tiers[0]!,
        {
          ...fixture.readback.tiers[1]!,
          members: [fixture.readback.tiers[1]!.members[0]!],
        },
      ],
    };
    const repairedAliases = new Map(afterAliases);
    repairedAliases.set(fallbackV7Key, fixture.aliases.get(fallbackV7Key)!);
    repairedAliases.set(sharedV2Key, fixture.aliases.get(sharedV2Key)!);
    const repaired = compareTierCapabilityRepairImpact({
      readback: disjointReadback,
      beforeAliases,
      afterAliases: repairedAliases,
      requirements: fixture.requirements,
      vendorPairs: [{ first: 'deep', second: 'review' }],
    });
    expect(repaired.cleared).toEqual([
      {
        code: 'missing-alias',
        tier: 'deep',
        position: 'fallback',
        fallbackIndex: 1,
        tierInventoryKey: fallbackV7Key,
        modelId: 'fallback',
        modelVersion: 7,
      },
    ]);
    expect(repaired.persisting).toEqual([]);
    expect(repaired.introduced).toEqual([]);
    expect(repaired.before).toEqual({ valid: false, validationError: 'validation-failed' });
    expect(repaired.after).toEqual({ valid: true });
  });
});
