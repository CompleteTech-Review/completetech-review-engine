import { describe, expect, it } from 'vitest';
import {
  tierScopeInventoryKey,
  tierScopeModelInventoryKey,
  validateTierReadback,
  type ScopedTierMappingReference,
  type TierMappingScope,
  type TierReadbackStoreMapping,
  type TierScopeReadbackInput,
  type TierScopeTrustedModel,
} from '../src/tier-scope-readback.js';

const fingerprint = (letter: string) => `sha256:${letter.repeat(64)}`;
const organization: TierMappingScope = { kind: 'organization', organizationId: 'org-rollout' };
const agent: TierMappingScope = {
  kind: 'agent',
  organizationId: 'org-rollout',
  repositoryId: 'repo-rollout',
  agentId: 'agent-rollout',
};
const sibling: TierMappingScope = {
  kind: 'agent',
  organizationId: 'org-rollout',
  repositoryId: 'repo-rollout',
  agentId: 'agent-sibling',
};

type Tier = 'deep' | 'verifier';
type Revision = 'old' | 'new';
type MappingFixture = {
  pin: ScopedTierMappingReference;
  stored: TierReadbackStoreMapping;
};
type CollisionKind = 'canonical alias identity' | 'required vendor fingerprint';

function fixture(kind: CollisionKind) {
  const modelRecords = new Map<string, TierScopeTrustedModel>();
  const mappings = new Map<string, MappingFixture>();
  const aliases = new Map<string, { identity: string; provider: string }>();
  const addModel = (id: string, identity: string, provider: string) => {
    aliases.set(id, { identity, provider });
    modelRecords.set(tierScopeModelInventoryKey(id, 1), {
      modelIdentity: identity,
      providerFingerprint: fingerprint(provider),
    });
    return { modelId: id, modelVersion: 1 };
  };
  const safe = (id: string, provider: string) => addModel(id, `${id}-identity`, provider);

  const dOldPrimary = safe('deep-old-primary', 'a');
  const vOldPrimary = safe('verify-old-primary', 'c');
  const dNewPrimary = safe('deep-new-primary', 'e');
  const vNewPrimary = safe('verify-new-primary', 'f');
  const dOldFallback = safe('deep-old-fallback', 'b');
  const vOldFallback = safe('verify-old-fallback', 'd');
  const dNewFallback =
    kind === 'canonical alias identity'
      ? addModel('deep-new-fallback-alias', aliases.get('verify-old-fallback')!.identity, 'a')
      : safe('deep-new-fallback', 'd');
  const vNewFallback =
    kind === 'canonical alias identity'
      ? addModel('verify-new-fallback-alias', aliases.get('deep-old-fallback')!.identity, 'c')
      : safe('verify-new-fallback', 'b');

  function addMapping(
    group: string,
    tier: Tier,
    revision: Revision,
    sourceScope: TierMappingScope,
    members: ReturnType<typeof addModel>[],
  ) {
    const id = `${group}-${tier}-${revision}`;
    const version = revision === 'old' ? 1 : 2;
    const poolId = `${id}-pool`;
    const poolVersion = version + 10;
    const pin: ScopedTierMappingReference = {
      id,
      version,
      tier,
      poolId,
      poolVersion,
      sourceScope,
    };
    mappings.set(`${group}:${tier}:${revision}`, {
      pin,
      stored: { id, version, tierKey: tier, poolId, poolVersion, members },
    });
    return pin;
  }

  const target = {
    deep: {
      old: addMapping('target', 'deep', 'old', agent, [dOldPrimary, dOldFallback]),
      new: addMapping('target', 'deep', 'new', agent, [dNewPrimary, dNewFallback]),
    },
    verifier: {
      old: addMapping('target', 'verifier', 'old', organization, [vOldPrimary, vOldFallback]),
      new: addMapping('target', 'verifier', 'new', organization, [vNewPrimary, vNewFallback]),
    },
  };
  const stableSibling = {
    deep: addMapping('sibling', 'deep', 'old', sibling, [safe('sibling-deep', 'a')]),
    verifier: addMapping('sibling', 'verifier', 'old', sibling, [safe('sibling-verifier', 'c')]),
  };

  const ownership = new Map<string, { tenant: string; scope: TierMappingScope }>();
  for (const { pin } of mappings.values()) {
    ownership.set(tierScopeInventoryKey('tenant-rollout', pin.id, pin.version), {
      tenant: 'tenant-rollout',
      scope: pin.sourceScope,
    });
  }
  const store = {
    async getTierMapping(tenant: string, ref: { id: string; version: number }) {
      if (tenant !== 'tenant-rollout') return null;
      return (
        [...mappings.values()].find(
          ({ stored }) => stored.id === ref.id && stored.version === ref.version,
        )?.stored ?? null
      );
    },
  };
  const inputFor = (
    deepRevision: Revision,
    verifierRevision: Revision,
  ): TierScopeReadbackInput => ({
    tenant: 'tenant-rollout',
    organizationId: 'org-rollout',
    repositoryId: 'repo-rollout',
    groups: [
      {
        agentId: 'agent-rollout',
        mappings: [target.deep[deepRevision], target.verifier[verifierRevision]],
      },
      { agentId: 'agent-sibling', mappings: [stableSibling.deep, stableSibling.verifier] },
    ],
    ownership,
    inventory: modelRecords,
    vendorPairs: [{ first: 'deep', second: 'verifier' }],
  });
  return { inputFor, store, target };
}

describe('scoped tier partial revision rollover', () => {
  it.each(['canonical alias identity', 'required vendor fingerprint'] as const)(
    'rejects both mixed mapping orders for a %s collision and restores old ordered members',
    async (kind) => {
      const f = fixture(kind);
      const old = await validateTierReadback(f.inputFor('old', 'old'), f.store);
      const current = await validateTierReadback(f.inputFor('new', 'new'), f.store);
      expect(old.groups[0]?.mappings.map(({ tier }) => tier)).toEqual(['deep', 'verifier']);
      expect(current.groups[0]?.mappings.map(({ tier }) => tier)).toEqual(['deep', 'verifier']);
      expect(old.groups[0]?.mappings[1]?.sourceScope).toEqual(organization);
      expect(current.groups[0]?.mappings[1]?.sourceScope).toEqual(organization);

      for (const [deepRevision, verifierRevision] of [
        ['new', 'old'],
        ['old', 'new'],
      ] as const) {
        await expect(
          validateTierReadback(f.inputFor(deepRevision, verifierRevision), f.store),
        ).rejects.toThrow('Invalid independent tier pools');
      }

      const restored = await validateTierReadback(f.inputFor('old', 'old'), f.store);
      expect(
        restored.groups[0]?.mappings.map(({ tier, members }) => [
          tier,
          members.map(({ modelId }) => modelId),
        ]),
      ).toEqual([
        ['deep', ['deep-old-primary', 'deep-old-fallback']],
        ['verifier', ['verify-old-primary', 'verify-old-fallback']],
      ]);
      expect(restored.groups[1]?.agentId).toBe('agent-sibling');
      expect(f.target.deep.old.sourceScope).toEqual(agent);
    },
  );
});
