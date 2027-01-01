import { describe, expect, it, vi } from 'vitest';
import { validateAliasPoolMapping } from '../src/alias-pool-validation.js';
import type { IndependentVendorPair } from '../src/independence.js';
import {
  tierScopeInventoryKey,
  tierScopeModelInventoryKey,
  validateTierReadback,
  type ScopedTierMappingReference,
  type TierMappingScope,
  type TierReadbackStoreMapping,
  type TierScopeInventoryEntry,
  type TierScopeTrustedModel,
} from '../src/tier-scope-readback.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;
const organization: TierMappingScope = { kind: 'organization', organizationId: 'org-1' };
const agentScope: TierMappingScope = {
  kind: 'agent',
  organizationId: 'org-1',
  repositoryId: 'repo-1',
  agentId: 'review-agent',
};

interface Member {
  alias: string;
  model: string;
  modelId: string;
  modelVersion: number;
  modelIdentity: string;
  providerFingerprint: string;
}

interface Pool {
  tier: string;
  primary: string;
  fallbacks: string[];
  sourceScope: TierMappingScope;
}

interface Scenario {
  label: string;
  pools: Pool[];
  members: Member[];
  vendorPairs: IndependentVendorPair[];
  accepted: boolean;
}

const members = {
  deep: {
    alias: 'deep-primary',
    model: 'deep-store-v1',
    modelId: 'deep-store',
    modelVersion: 1,
    modelIdentity: 'canonical-deep',
    providerFingerprint: vendorA,
  },
  deepFallback: {
    alias: 'deep-fallback',
    model: 'deep-store-v2',
    modelId: 'deep-store',
    modelVersion: 2,
    modelIdentity: 'canonical-deep-fallback',
    providerFingerprint: vendorA,
  },
  verify: {
    alias: 'verify-primary',
    model: 'verify-store-v1',
    modelId: 'verify-store',
    modelVersion: 1,
    modelIdentity: 'canonical-verify',
    providerFingerprint: vendorB,
  },
  verifyFallback: {
    alias: 'verify-fallback',
    model: 'verify-store-v2',
    modelId: 'verify-store',
    modelVersion: 2,
    modelIdentity: 'canonical-verify-fallback',
    providerFingerprint: vendorC,
  },
};

function basePools(): Pool[] {
  return [
    {
      tier: 'deep',
      primary: 'deep-primary',
      fallbacks: ['deep-fallback'],
      sourceScope: organization,
    },
    {
      tier: 'verifier',
      primary: 'verify-primary',
      fallbacks: ['verify-fallback'],
      sourceScope: agentScope,
    },
  ];
}

const scenarios: Scenario[] = [
  {
    label: 'fallback colliding with another tier primary',
    pools: basePools(),
    members: [
      members.deep,
      { ...members.deepFallback, modelIdentity: 'canonical-verify' },
      members.verify,
      members.verifyFallback,
    ],
    vendorPairs: [{ first: 'deep', second: 'verifier' }],
    accepted: false,
  },
  {
    label: 'two fallback aliases hiding one identity',
    pools: basePools(),
    members: [
      members.deep,
      { ...members.deepFallback, modelIdentity: 'shared-fallback' },
      members.verify,
      { ...members.verifyFallback, modelIdentity: 'shared-fallback' },
    ],
    vendorPairs: [{ first: 'deep', second: 'verifier' }],
    accepted: false,
  },
  {
    label: 'same vendor with a vendor constraint',
    pools: basePools(),
    members: [
      members.deep,
      { ...members.deepFallback, providerFingerprint: vendorB },
      members.verify,
      members.verifyFallback,
    ],
    vendorPairs: [{ first: 'deep', second: 'verifier' }],
    accepted: false,
  },
  {
    label: 'same vendor without a vendor constraint',
    pools: basePools(),
    members: [
      members.deep,
      { ...members.deepFallback, providerFingerprint: vendorB },
      members.verify,
      members.verifyFallback,
    ],
    vendorPairs: [],
    accepted: true,
  },
  {
    label: 'reordered members and an unrelated group control',
    pools: basePools(),
    members: [members.deepFallback, members.deep, members.verifyFallback, members.verify],
    vendorPairs: [{ first: 'deep', second: 'verifier' }],
    accepted: true,
  },
];

function exercise(scenario: Scenario, runAlias = true) {
  const snapshot = scenario.members.map((member) => ({
    alias: member.alias,
    model: member.model,
    modelIdentity: member.modelIdentity,
    providerFingerprint: member.providerFingerprint,
    capabilities: { streaming: true, structuredOutput: true },
  }));
  const aliasResult = runAlias
    ? validateAliasPoolMapping({
        tiers: scenario.pools.map(({ tier, primary, fallbacks }) => ({ tier, primary, fallbacks })),
        requirements: scenario.members.map(({ alias }) => ({
          alias,
          capabilities: ['structuredOutput'],
        })),
        snapshot,
        vendorPairs: scenario.vendorPairs,
      })
    : undefined;

  const pins: ScopedTierMappingReference[] = scenario.pools.map((pool, index) => ({
    id: `${pool.tier}-mapping`,
    version: index + 1,
    tier: pool.tier,
    poolId: `${pool.tier}-pool`,
    poolVersion: index + 11,
    sourceScope: pool.sourceScope,
  }));
  const membersByTier = new Map(
    scenario.pools.map((pool) => [
      pool.tier,
      scenario.members.filter((member) => [pool.primary, ...pool.fallbacks].includes(member.alias)),
    ]),
  );
  const storeRows = new Map<string, TierReadbackStoreMapping>();
  const ownership = new Map<string, TierScopeInventoryEntry>();
  for (const [index, pin] of pins.entries()) {
    storeRows.set(`${pin.id}@${pin.version}`, {
      id: pin.id,
      version: pin.version,
      tierKey: pin.tier,
      poolId: pin.poolId,
      poolVersion: pin.poolVersion,
      members: (membersByTier.get(pin.tier) ?? []).map(({ modelId, modelVersion }) => ({
        modelId,
        modelVersion,
      })),
    });
    ownership.set(tierScopeInventoryKey('tenant-1', pin.id, pin.version), {
      tenant: 'tenant-1',
      scope: index === 0 ? organization : agentScope,
    });
  }
  const inventory = new Map<string, TierScopeTrustedModel>(
    scenario.members.map((member) => [
      tierScopeModelInventoryKey(member.modelId, member.modelVersion),
      { modelIdentity: member.modelIdentity, providerFingerprint: member.providerFingerprint },
    ]),
  );
  // A separate agent may reuse a model identity; its voting pool is out of scope here.
  const unrelatedScope: TierMappingScope = {
    kind: 'agent',
    organizationId: 'org-1',
    repositoryId: 'repo-1',
    agentId: 'other-agent',
  };
  const unrelatedPins: ScopedTierMappingReference[] = [
    {
      id: 'other-deep-map',
      version: 1,
      tier: 'deep',
      poolId: 'other-deep-pool',
      poolVersion: 1,
      sourceScope: unrelatedScope,
    },
    {
      id: 'other-verifier-map',
      version: 1,
      tier: 'verifier',
      poolId: 'other-verifier-pool',
      poolVersion: 1,
      sourceScope: unrelatedScope,
    },
  ];
  for (const pin of unrelatedPins) {
    ownership.set(tierScopeInventoryKey('tenant-1', pin.id, pin.version), {
      tenant: 'tenant-1',
      scope: unrelatedScope,
    });
    const member = pin.tier === 'deep' ? members.deep : members.verify;
    storeRows.set(`${pin.id}@${pin.version}`, {
      id: pin.id,
      version: pin.version,
      tierKey: pin.tier,
      poolId: pin.poolId,
      poolVersion: pin.poolVersion,
      members: [{ modelId: member.modelId, modelVersion: member.modelVersion }],
    });
  }
  const getTierMapping = vi.fn(
    async (_tenant: string, ref: { id: string; version: number }) =>
      storeRows.get(`${ref.id}@${ref.version}`) ?? null,
  );
  return {
    aliasResult,
    scoped: validateTierReadback(
      {
        tenant: 'tenant-1',
        organizationId: 'org-1',
        repositoryId: 'repo-1',
        groups: [
          { agentId: 'review-agent', mappings: pins },
          { agentId: 'other-agent', mappings: unrelatedPins },
        ],
        ownership,
        inventory,
        vendorPairs: scenario.vendorPairs,
      },
      { getTierMapping },
    ),
  };
}

const canonicalMembers = (members: readonly { modelIdentity: string }[]) =>
  members.map(({ modelIdentity }) => modelIdentity).sort();

describe('alias pool and scoped tier readback independence parity', () => {
  for (const scenario of scenarios) {
    it(`${scenario.accepted ? 'accepts' : 'rejects'} ${scenario.label} in both validators`, async () => {
      if (!scenario.accepted) {
        expect(() => exercise(scenario)).toThrow(TypeError);
        const { scoped } = exercise(scenario, false);
        await expect(scoped).rejects.toThrow(TypeError);
        return;
      }

      const { aliasResult, scoped } = exercise(scenario);
      const scopedResult = await scoped;
      expect(aliasResult).toBeDefined();
      expect(scopedResult.groups.map(({ agentId }) => agentId)).toEqual([
        'review-agent',
        'other-agent',
      ]);
      const aliasByTier = new Map<string, string[]>();
      for (const tier of aliasResult!.tiers) {
        aliasByTier.set(
          tier.tier,
          aliasResult!.aliases
            .filter(({ alias }) => [tier.primary, ...tier.fallbacks].includes(alias))
            .map(({ modelIdentity }) => modelIdentity)
            .sort(),
        );
      }
      const scopedByTier = new Map(
        scopedResult.groups[0]!.mappings.map((mapping) => [
          mapping.tier,
          canonicalMembers(mapping.members),
        ]),
      );
      expect([...scopedByTier]).toEqual([...aliasByTier]);
    });
  }
});
