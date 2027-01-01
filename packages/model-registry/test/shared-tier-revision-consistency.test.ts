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
} from '../src/tier-scope-readback.js';
import type { IndependentVendorPair } from '../src/independence.js';

type MutableInput = Omit<TierScopeReadbackInput, 'groups' | 'ownership' | 'vendorPairs'> & {
  groups: Array<{
    agentId: string;
    mappings: Array<{
      -readonly [K in keyof ScopedTierMappingReference]: ScopedTierMappingReference[K];
    }>;
  }>;
  ownership: Map<string, TierScopeInventoryEntry>;
  vendorPairs: IndependentVendorPair[];
};

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;

const orgScope: TierMappingScope = { kind: 'organization', organizationId: 'org-1' };
const repoScope: TierMappingScope = {
  kind: 'repository',
  organizationId: 'org-1',
  repositoryId: 'repo-a',
};
const agent1VerifyScope: TierMappingScope = {
  kind: 'agent',
  organizationId: 'org-1',
  repositoryId: 'repo-a',
  agentId: 'agent-1',
};
const agent2VerifyScope: TierMappingScope = {
  kind: 'agent',
  organizationId: 'org-1',
  repositoryId: 'repo-a',
  agentId: 'agent-2',
};

function sharedOrgPin(): ScopedTierMappingReference {
  return {
    id: 'org-deep',
    version: 1,
    tier: 'deep',
    poolId: 'org-deep-pool',
    poolVersion: 1,
    sourceScope: { ...orgScope },
  };
}

function fixture() {
  const ownership = new Map<string, TierScopeInventoryEntry>([
    [tierScopeInventoryKey('tenant-1', 'org-deep', 1), { tenant: 'tenant-1', scope: orgScope }],
    [
      tierScopeInventoryKey('tenant-1', 'verify-1', 1),
      { tenant: 'tenant-1', scope: agent1VerifyScope },
    ],
    [
      tierScopeInventoryKey('tenant-1', 'verify-2', 1),
      { tenant: 'tenant-1', scope: agent2VerifyScope },
    ],
  ]);

  const input: MutableInput = {
    tenant: 'tenant-1',
    organizationId: 'org-1',
    repositoryId: 'repo-a',
    groups: [
      {
        agentId: 'agent-1',
        mappings: [
          sharedOrgPin(),
          {
            id: 'verify-1',
            version: 1,
            tier: 'verify',
            poolId: 'verify-pool-1',
            poolVersion: 1,
            sourceScope: { ...agent1VerifyScope },
          },
        ],
      },
      {
        agentId: 'agent-2',
        mappings: [
          sharedOrgPin(),
          {
            id: 'verify-2',
            version: 1,
            tier: 'verify',
            poolId: 'verify-pool-2',
            poolVersion: 1,
            sourceScope: { ...agent2VerifyScope },
          },
        ],
      },
    ],
    ownership,
    inventory: new Map([
      [
        tierScopeModelInventoryKey('deep-primary', 1),
        { modelIdentity: 'model-a', providerFingerprint: vendorA },
      ],
      [
        tierScopeModelInventoryKey('deep-fallback', 1),
        { modelIdentity: 'model-c', providerFingerprint: vendorC },
      ],
      [
        tierScopeModelInventoryKey('verify-b', 1),
        { modelIdentity: 'model-b', providerFingerprint: vendorB },
      ],
      [
        tierScopeModelInventoryKey('verify-c', 1),
        { modelIdentity: 'model-c', providerFingerprint: vendorC },
      ],
    ]),
    vendorPairs: [{ first: 'deep', second: 'verify' }],
  };

  const storeRows: Record<string, TierReadbackStoreMapping> = {
    'org-deep@1': {
      id: 'org-deep',
      version: 1,
      tierKey: 'deep',
      poolId: 'org-deep-pool',
      poolVersion: 1,
      members: [
        { modelId: 'deep-primary', modelVersion: 1 },
        { modelId: 'deep-fallback', modelVersion: 1 },
      ],
    },
    'verify-1@1': {
      id: 'verify-1',
      version: 1,
      tierKey: 'verify',
      poolId: 'verify-pool-1',
      poolVersion: 1,
      members: [{ modelId: 'verify-b', modelVersion: 1 }],
    },
    'verify-2@1': {
      id: 'verify-2',
      version: 1,
      tierKey: 'verify',
      poolId: 'verify-pool-2',
      poolVersion: 1,
      members: [{ modelId: 'verify-b', modelVersion: 1 }],
    },
  };

  const getTierMapping = vi.fn(
    async (_tenant: string, ref: { readonly id: string; readonly version: number }) =>
      storeRows[`${ref.id}@${ref.version}`] ?? null,
  );

  return { input, storeRows, getTierMapping };
}

describe('shared tier revision consistency', () => {
  it('reads an organization pin shared by two agents once and gives both identical immutable ordered members', async () => {
    const f = fixture();
    let orgReads = 0;
    const store = {
      getTierMapping: vi.fn(
        async (_tenant: string, ref: { readonly id: string; readonly version: number }) => {
          if (ref.id === 'org-deep' && ref.version === 1) {
            orgReads += 1;
            if (orgReads === 1) {
              return {
                id: 'org-deep',
                version: 1,
                tierKey: 'deep',
                poolId: 'org-deep-pool',
                poolVersion: 1,
                members: [
                  { modelId: 'deep-primary', modelVersion: 1 },
                  { modelId: 'deep-fallback', modelVersion: 1 },
                ],
              };
            }
            return {
              id: 'org-deep',
              version: 1,
              tierKey: 'deep',
              poolId: 'org-deep-pool',
              poolVersion: 1,
              members: [
                { modelId: 'deep-fallback', modelVersion: 1 },
                { modelId: 'deep-primary', modelVersion: 1 },
              ],
            };
          }
          return f.storeRows[`${ref.id}@${ref.version}`] ?? null;
        },
      ),
    };

    const snapshot = await validateTierReadback(f.input, store);
    expect(orgReads).toBe(1);
    expect(store.getTierMapping).toHaveBeenCalledTimes(3);

    const firstDeep = snapshot.groups[0]!.mappings[0]!;
    const secondDeep = snapshot.groups[1]!.mappings[0]!;
    expect(firstDeep.members).toEqual(secondDeep.members);
    expect(firstDeep.members.map((m) => m.modelId)).toEqual(['deep-primary', 'deep-fallback']);
    expect(Object.isFrozen(firstDeep.members)).toBe(true);
    expect(Object.isFrozen(secondDeep.members)).toBe(true);
    expect(Object.isFrozen(firstDeep.members[0]!)).toBe(true);
    expect(Object.isFrozen(secondDeep.members[0]!)).toBe(true);
  });

  it('allows a repository override at a different revision alongside an organization pin', async () => {
    const f = fixture();
    f.input.ownership.set(tierScopeInventoryKey('tenant-1', 'org-deep', 2), {
      tenant: 'tenant-1',
      scope: repoScope,
    });
    f.input.groups[1]!.mappings[0] = {
      id: 'org-deep',
      version: 2,
      tier: 'deep',
      poolId: 'repo-deep-pool',
      poolVersion: 3,
      sourceScope: { ...repoScope },
    };
    f.storeRows['org-deep@2'] = {
      id: 'org-deep',
      version: 2,
      tierKey: 'deep',
      poolId: 'repo-deep-pool',
      poolVersion: 3,
      members: [{ modelId: 'deep-fallback', modelVersion: 1 }],
    };

    const snapshot = await validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    expect(f.getTierMapping).toHaveBeenCalledTimes(4);
    expect(snapshot.groups[0]!.mappings[0]!.version).toBe(1);
    expect(snapshot.groups[0]!.mappings[0]!.sourceScope).toEqual(orgScope);
    expect(snapshot.groups[1]!.mappings[0]!.version).toBe(2);
    expect(snapshot.groups[1]!.mappings[0]!.sourceScope).toEqual(repoScope);
    expect(snapshot.groups[0]!.mappings[0]!.members.map((m) => m.modelId)).toEqual([
      'deep-primary',
      'deep-fallback',
    ]);
    expect(snapshot.groups[1]!.mappings[0]!.members.map((m) => m.modelId)).toEqual([
      'deep-fallback',
    ]);
  });

  it('rejects conflicting metadata for repeated mapping revisions before reading the store', async () => {
    const cases: Array<{ name: string; mutate: (pin: ScopedTierMappingReference) => void }> = [
      {
        name: 'different tier',
        mutate: (pin) => {
          (pin as { tier: string }).tier = 'standard';
        },
      },
      {
        name: 'different poolId',
        mutate: (pin) => {
          (pin as { poolId: string }).poolId = 'other-pool';
        },
      },
      {
        name: 'different poolVersion',
        mutate: (pin) => {
          (pin as { poolVersion: number }).poolVersion = 99;
        },
      },
      {
        name: 'different sourceScope',
        mutate: (pin) => {
          (pin as { sourceScope: TierMappingScope }).sourceScope = { ...repoScope };
        },
      },
    ];

    for (const testCase of cases) {
      const f = fixture();
      if (testCase.name === 'different sourceScope') {
        f.input.ownership.set(tierScopeInventoryKey('tenant-1', 'org-deep', 1), {
          tenant: 'tenant-1',
          scope: repoScope,
        });
      }
      testCase.mutate(f.input.groups[1]!.mappings[0]!);
      await expect(
        validateTierReadback(f.input, { getTierMapping: f.getTierMapping }),
        testCase.name,
      ).rejects.toThrow('Invalid tier mapping readback');
      expect(f.getTierMapping, testCase.name).not.toHaveBeenCalled();
    }
  });

  it('validates independence separately and rejects a shared fallback that collides only with the second agent verifier', async () => {
    const f = fixture();
    f.storeRows['verify-2@1'] = {
      id: 'verify-2',
      version: 1,
      tierKey: 'verify',
      poolId: 'verify-pool-2',
      poolVersion: 1,
      members: [{ modelId: 'verify-c', modelVersion: 1 }],
    };

    await expect(
      validateTierReadback(f.input, { getTierMapping: f.getTierMapping }),
    ).rejects.toThrow('Invalid independent tier pools');
    expect(f.getTierMapping).toHaveBeenCalledTimes(3);
  });

  it('does not retain any cache between calls or tenants', async () => {
    const f1 = fixture();
    const first = await validateTierReadback(f1.input, { getTierMapping: f1.getTierMapping });
    expect(f1.getTierMapping).toHaveBeenCalledTimes(3);
    expect(first.groups[0]!.mappings[0]!.members.map((m) => m.modelId)).toEqual([
      'deep-primary',
      'deep-fallback',
    ]);

    // Second call for the same tenant must read the store again.
    const f2 = fixture();
    f2.storeRows['org-deep@1'] = {
      ...f2.storeRows['org-deep@1']!,
      members: [
        { modelId: 'deep-fallback', modelVersion: 1 },
        { modelId: 'deep-primary', modelVersion: 1 },
      ],
    };
    const second = await validateTierReadback(f2.input, { getTierMapping: f2.getTierMapping });
    expect(f2.getTierMapping).toHaveBeenCalledTimes(3);
    expect(second.groups[0]!.mappings[0]!.members.map((m) => m.modelId)).toEqual([
      'deep-fallback',
      'deep-primary',
    ]);

    // Call for a different tenant must read the store independently.
    const f3 = fixture();
    (f3.input as { tenant: string }).tenant = 'tenant-2';
    f3.input.ownership = new Map<string, TierScopeInventoryEntry>([
      [tierScopeInventoryKey('tenant-2', 'org-deep', 1), { tenant: 'tenant-2', scope: orgScope }],
      [
        tierScopeInventoryKey('tenant-2', 'verify-1', 1),
        { tenant: 'tenant-2', scope: agent1VerifyScope },
      ],
      [
        tierScopeInventoryKey('tenant-2', 'verify-2', 1),
        { tenant: 'tenant-2', scope: agent2VerifyScope },
      ],
    ]);
    f3.storeRows['org-deep@1'] = {
      ...f3.storeRows['org-deep@1']!,
      members: [{ modelId: 'deep-primary', modelVersion: 1 }],
    };
    const third = await validateTierReadback(f3.input, { getTierMapping: f3.getTierMapping });
    expect(f3.getTierMapping).toHaveBeenCalledTimes(3);
    expect(f3.getTierMapping).toHaveBeenCalledWith('tenant-2', { id: 'org-deep', version: 1 });
    expect(third.tenant).toBe('tenant-2');
    expect(third.groups[0]!.mappings[0]!.members.map((m) => m.modelId)).toEqual(['deep-primary']);
  });
});
