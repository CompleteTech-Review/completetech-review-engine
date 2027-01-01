import { describe, expect, it, vi } from 'vitest';
import {
  tierScopeInventoryKey,
  tierScopeModelInventoryKey,
  validateTierReadback,
  type ScopedTierMappingReference,
  type TierMappingScope,
  type TierReadbackStoreMapping,
  type TierScopeInventoryEntry,
  type TierScopeReadbackInput,
  type TierScopeTrustedModel,
} from '../src/tier-scope-readback.js';
import type { IndependentVendorPair } from '../src/independence.js';

type MutableGroup = {
  agentId: string;
  mappings: Array<{
    -readonly [K in keyof ScopedTierMappingReference]: ScopedTierMappingReference[K];
  }>;
};

type MutableInput = Omit<
  TierScopeReadbackInput,
  'groups' | 'ownership' | 'inventory' | 'vendorPairs'
> & {
  groups: MutableGroup[];
  ownership: Map<string, TierScopeInventoryEntry>;
  inventory: Map<string, TierScopeTrustedModel>;
  vendorPairs: IndependentVendorPair[];
};

const tenant = 'tenant-1';
const organizationId = 'org-1';
const repositoryId = 'repo-a';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;

const orgScope: TierMappingScope = { kind: 'organization', organizationId };
const repoScope: TierMappingScope = { kind: 'repository', organizationId, repositoryId };
const siblingRepoScope: TierMappingScope = {
  kind: 'repository',
  organizationId,
  repositoryId: 'repo-b',
};
const alphaAgentScope: TierMappingScope = {
  kind: 'agent',
  organizationId,
  repositoryId,
  agentId: 'agent-alpha',
};
const betaAgentScope: TierMappingScope = {
  kind: 'agent',
  organizationId,
  repositoryId,
  agentId: 'agent-beta',
};

const vendorPairs: IndependentVendorPair[] = [{ first: 'deep', second: 'verify' }];

function diamondFixture() {
  const orgDeepPin: ScopedTierMappingReference = {
    id: 'org-deep-map',
    version: 1,
    tier: 'deep',
    poolId: 'org-deep-pool',
    poolVersion: 1,
    sourceScope: orgScope,
  };
  const orgDeepControlPin: ScopedTierMappingReference = {
    id: 'org-deep-control-map',
    version: 1,
    tier: 'deep',
    poolId: 'org-deep-control-pool',
    poolVersion: 1,
    sourceScope: orgScope,
  };
  const repoDeepOverridePin: ScopedTierMappingReference = {
    id: 'repo-deep-override',
    version: 2,
    tier: 'deep',
    poolId: 'repo-deep-pool',
    poolVersion: 2,
    sourceScope: repoScope,
  };
  const alphaVerifyPin: ScopedTierMappingReference = {
    id: 'alpha-verify-map',
    version: 1,
    tier: 'verify',
    poolId: 'alpha-verify-pool',
    poolVersion: 1,
    sourceScope: alphaAgentScope,
  };
  const betaVerifyPin: ScopedTierMappingReference = {
    id: 'beta-verify-map',
    version: 1,
    tier: 'verify',
    poolId: 'beta-verify-pool',
    poolVersion: 1,
    sourceScope: betaAgentScope,
  };

  const ownership = new Map<string, TierScopeInventoryEntry>([
    [tierScopeInventoryKey(tenant, 'org-deep-map', 1), { tenant, scope: orgScope }],
    [tierScopeInventoryKey(tenant, 'org-deep-control-map', 1), { tenant, scope: orgScope }],
    [tierScopeInventoryKey(tenant, 'repo-deep-override', 2), { tenant, scope: repoScope }],
    [tierScopeInventoryKey(tenant, 'alpha-verify-map', 1), { tenant, scope: alphaAgentScope }],
    [tierScopeInventoryKey(tenant, 'beta-verify-map', 1), { tenant, scope: betaAgentScope }],
  ]);

  const inventory = new Map<string, TierScopeTrustedModel>([
    [
      tierScopeModelInventoryKey('deep-org-alias', 1),
      { modelIdentity: 'shared-model', providerFingerprint: vendorA },
    ],
    [
      tierScopeModelInventoryKey('deep-control-alias', 1),
      { modelIdentity: 'control-deep-model', providerFingerprint: vendorA },
    ],
    [
      tierScopeModelInventoryKey('deep-override-alias', 1),
      { modelIdentity: 'override-model', providerFingerprint: vendorA },
    ],
    [
      tierScopeModelInventoryKey('alpha-verify-alias', 1),
      { modelIdentity: 'shared-model', providerFingerprint: vendorC },
    ],
    [
      tierScopeModelInventoryKey('beta-verify-alias', 1),
      { modelIdentity: 'beta-verify-model', providerFingerprint: vendorB },
    ],
  ]);

  const storeRows: Record<string, TierReadbackStoreMapping> = {
    'org-deep-map@1': {
      id: 'org-deep-map',
      version: 1,
      tierKey: 'deep',
      poolId: 'org-deep-pool',
      poolVersion: 1,
      members: [{ modelId: 'deep-org-alias', modelVersion: 1 }],
    },
    'org-deep-control-map@1': {
      id: 'org-deep-control-map',
      version: 1,
      tierKey: 'deep',
      poolId: 'org-deep-control-pool',
      poolVersion: 1,
      members: [{ modelId: 'deep-control-alias', modelVersion: 1 }],
    },
    'repo-deep-override@2': {
      id: 'repo-deep-override',
      version: 2,
      tierKey: 'deep',
      poolId: 'repo-deep-pool',
      poolVersion: 2,
      members: [{ modelId: 'deep-override-alias', modelVersion: 1 }],
    },
    'alpha-verify-map@1': {
      id: 'alpha-verify-map',
      version: 1,
      tierKey: 'verify',
      poolId: 'alpha-verify-pool',
      poolVersion: 1,
      members: [{ modelId: 'alpha-verify-alias', modelVersion: 1 }],
    },
    'beta-verify-map@1': {
      id: 'beta-verify-map',
      version: 1,
      tierKey: 'verify',
      poolId: 'beta-verify-pool',
      poolVersion: 1,
      members: [{ modelId: 'beta-verify-alias', modelVersion: 1 }],
    },
  };

  const getTierMapping = vi.fn(
    async (_tenant: string, ref: { id: string; version: number }) =>
      storeRows[`${ref.id}@${ref.version}`] ?? null,
  );

  const makeInput = (groups: MutableGroup[]): MutableInput => ({
    tenant,
    organizationId,
    repositoryId,
    groups,
    ownership,
    inventory,
    vendorPairs: [...vendorPairs],
  });

  return {
    orgDeepPin,
    orgDeepControlPin,
    repoDeepOverridePin,
    alphaVerifyPin,
    betaVerifyPin,
    ownership,
    inventory,
    storeRows,
    getTierMapping,
    makeInput,
  };
}

describe('tier inheritance diamond replay', () => {
  it('replays before and after returning an override to inheritance, catching canonical model collision', async () => {
    const f = diamondFixture();

    const before = await validateTierReadback(
      f.makeInput([
        {
          agentId: 'agent-alpha',
          mappings: [{ ...f.repoDeepOverridePin }, { ...f.alphaVerifyPin }],
        },
        { agentId: 'agent-beta', mappings: [{ ...f.orgDeepPin }, { ...f.betaVerifyPin }] },
      ]),
      { getTierMapping: f.getTierMapping },
    );

    expect(before.groups.map((g) => g.agentId)).toEqual(['agent-alpha', 'agent-beta']);
    expect(
      before.groups[0]?.mappings.map(({ tier, id, version, sourceScope }) => ({
        tier,
        id,
        version,
        sourceScope,
      })),
    ).toEqual([
      { tier: 'deep', id: 'repo-deep-override', version: 2, sourceScope: repoScope },
      { tier: 'verify', id: 'alpha-verify-map', version: 1, sourceScope: alphaAgentScope },
    ]);
    expect(
      before.groups[1]?.mappings.map(({ tier, id, version, sourceScope }) => ({
        tier,
        id,
        version,
        sourceScope,
      })),
    ).toEqual([
      { tier: 'deep', id: 'org-deep-map', version: 1, sourceScope: orgScope },
      { tier: 'verify', id: 'beta-verify-map', version: 1, sourceScope: betaAgentScope },
    ]);

    // Move only agent-alpha's deep override back to the inherited organization pin.
    // Even though vendor fingerprints differ (vendorA vs vendorC), deep-org-alias@1 and
    // alpha-verify-alias@1 resolve to the same canonical modelIdentity ("shared-model").
    await expect(
      validateTierReadback(
        f.makeInput([
          { agentId: 'agent-alpha', mappings: [{ ...f.orgDeepPin }, { ...f.alphaVerifyPin }] },
          { agentId: 'agent-beta', mappings: [{ ...f.orgDeepPin }, { ...f.betaVerifyPin }] },
        ]),
        { getTierMapping: f.getTierMapping },
      ),
    ).rejects.toThrow('Invalid independent tier pools');
  });

  it('passes the distinct-model control when returning the override to an inherited org pin', async () => {
    const f = diamondFixture();

    const before = await validateTierReadback(
      f.makeInput([
        {
          agentId: 'agent-alpha',
          mappings: [{ ...f.repoDeepOverridePin }, { ...f.alphaVerifyPin }],
        },
        { agentId: 'agent-beta', mappings: [{ ...f.orgDeepControlPin }, { ...f.betaVerifyPin }] },
      ]),
      { getTierMapping: f.getTierMapping },
    );

    const after = await validateTierReadback(
      f.makeInput([
        { agentId: 'agent-alpha', mappings: [{ ...f.orgDeepControlPin }, { ...f.alphaVerifyPin }] },
        { agentId: 'agent-beta', mappings: [{ ...f.orgDeepControlPin }, { ...f.betaVerifyPin }] },
      ]),
      { getTierMapping: f.getTierMapping },
    );

    expect(before.groups[0]?.mappings[0]).toMatchObject({
      id: 'repo-deep-override',
      version: 2,
      sourceScope: repoScope,
    });
    expect(after.groups[0]?.mappings[0]).toMatchObject({
      id: 'org-deep-control-map',
      version: 1,
      sourceScope: orgScope,
    });
    expect(after.groups[1]?.mappings[0]).toMatchObject({
      id: 'org-deep-control-map',
      version: 1,
      sourceScope: orgScope,
    });
  });

  it('still succeeds when reading the unaffected sibling alone', async () => {
    const f = diamondFixture();

    const siblingOnly = await validateTierReadback(
      f.makeInput([
        { agentId: 'agent-beta', mappings: [{ ...f.orgDeepPin }, { ...f.betaVerifyPin }] },
      ]),
      { getTierMapping: f.getTierMapping },
    );

    expect(siblingOnly.groups).toHaveLength(1);
    expect(siblingOnly.groups[0]?.agentId).toBe('agent-beta');
    expect(siblingOnly.groups[0]?.mappings[0]).toMatchObject({
      id: 'org-deep-map',
      version: 1,
      sourceScope: orgScope,
      members: [
        {
          modelId: 'deep-org-alias',
          modelVersion: 1,
          modelIdentity: 'shared-model',
          providerFingerprint: vendorA,
        },
      ],
    });
    expect(f.getTierMapping).toHaveBeenCalledTimes(2);
  });

  it('keeps old pins reproducible after returning to inheritance', async () => {
    const f = diamondFixture();

    const original = await validateTierReadback(
      f.makeInput([
        {
          agentId: 'agent-alpha',
          mappings: [{ ...f.repoDeepOverridePin }, { ...f.alphaVerifyPin }],
        },
        { agentId: 'agent-beta', mappings: [{ ...f.orgDeepPin }, { ...f.betaVerifyPin }] },
      ]),
      { getTierMapping: f.getTierMapping },
    );

    // Attempt the colliding return to inheritance.
    await expect(
      validateTierReadback(
        f.makeInput([
          { agentId: 'agent-alpha', mappings: [{ ...f.orgDeepPin }, { ...f.alphaVerifyPin }] },
          { agentId: 'agent-beta', mappings: [{ ...f.orgDeepPin }, { ...f.betaVerifyPin }] },
        ]),
        { getTierMapping: f.getTierMapping },
      ),
    ).rejects.toThrow('Invalid independent tier pools');

    // Replaying the old pin reproduces the exact prior snapshot.
    const replayed = await validateTierReadback(
      f.makeInput([
        {
          agentId: 'agent-alpha',
          mappings: [{ ...f.repoDeepOverridePin }, { ...f.alphaVerifyPin }],
        },
        { agentId: 'agent-beta', mappings: [{ ...f.orgDeepPin }, { ...f.betaVerifyPin }] },
      ]),
      { getTierMapping: f.getTierMapping },
    );

    expect(replayed).toEqual(original);
  });

  it('preserves source scopes and frozen provenance across group reordering', async () => {
    const f = diamondFixture();

    const forward = await validateTierReadback(
      f.makeInput([
        {
          agentId: 'agent-alpha',
          mappings: [{ ...f.repoDeepOverridePin }, { ...f.alphaVerifyPin }],
        },
        { agentId: 'agent-beta', mappings: [{ ...f.orgDeepPin }, { ...f.betaVerifyPin }] },
      ]),
      { getTierMapping: f.getTierMapping },
    );
    const reversed = await validateTierReadback(
      f.makeInput([
        { agentId: 'agent-beta', mappings: [{ ...f.orgDeepPin }, { ...f.betaVerifyPin }] },
        {
          agentId: 'agent-alpha',
          mappings: [{ ...f.repoDeepOverridePin }, { ...f.alphaVerifyPin }],
        },
      ]),
      { getTierMapping: f.getTierMapping },
    );

    const summarize = (snapshot: typeof forward) =>
      new Map(
        snapshot.groups.map((group) => [
          group.agentId,
          group.mappings.map(
            ({ id, version, tier, poolId, poolVersion, sourceScope, members }) => ({
              id,
              version,
              tier,
              poolId,
              poolVersion,
              sourceScope,
              frozenScope: Object.isFrozen(sourceScope),
              members,
            }),
          ),
        ]),
      );

    expect(summarize(reversed)).toEqual(summarize(forward));
  });

  it('rejects a wrong owner revision before consuming the mapping store', async () => {
    const f = diamondFixture();
    // Only revision 1 is registered under the ownership inventory; revision 2 is requested.
    f.ownership.delete(tierScopeInventoryKey(tenant, 'repo-deep-override', 2));
    f.ownership.set(tierScopeInventoryKey(tenant, 'repo-deep-override', 1), {
      tenant,
      scope: repoScope,
    });

    await expect(
      validateTierReadback(
        f.makeInput([
          {
            agentId: 'agent-alpha',
            mappings: [{ ...f.repoDeepOverridePin }, { ...f.alphaVerifyPin }],
          },
          { agentId: 'agent-beta', mappings: [{ ...f.orgDeepPin }, { ...f.betaVerifyPin }] },
        ]),
        { getTierMapping: f.getTierMapping },
      ),
    ).rejects.toThrow('Invalid tier mapping readback');
    expect(f.getTierMapping).not.toHaveBeenCalled();

    // A revision owned by a sibling repository also fails before any store read.
    const g = diamondFixture();
    g.ownership.set(tierScopeInventoryKey(tenant, 'repo-deep-override', 2), {
      tenant,
      scope: siblingRepoScope,
    });

    await expect(
      validateTierReadback(
        g.makeInput([
          {
            agentId: 'agent-alpha',
            mappings: [{ ...g.repoDeepOverridePin }, { ...g.alphaVerifyPin }],
          },
          { agentId: 'agent-beta', mappings: [{ ...g.orgDeepPin }, { ...g.betaVerifyPin }] },
        ]),
        { getTierMapping: g.getTierMapping },
      ),
    ).rejects.toThrow('Invalid tier mapping readback');
    expect(g.getTierMapping).not.toHaveBeenCalled();
  });
});
