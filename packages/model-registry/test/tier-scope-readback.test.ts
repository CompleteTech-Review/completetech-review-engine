import { describe, expect, it, vi } from 'vitest';
import {
  tierScopeInventoryKey,
  tierScopeModelInventoryKey,
  validateTierReadback,
  type ScopedTierMappingReference,
  type TierMappingScope,
  type TierScopeInventoryEntry,
  type TierScopeReadbackInput,
  type TierReadbackStoreMapping,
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
const org: TierMappingScope = { kind: 'organization', organizationId: 'org-1' };
const repoB: TierMappingScope = {
  kind: 'repository',
  organizationId: 'org-1',
  repositoryId: 'repo-b',
};

function fixture() {
  const mappings: TierScopeReadbackInput['groups'][number]['mappings'][number][] = [
    {
      id: 'deep-map',
      version: 2,
      tier: 'deep',
      poolId: 'deep-pool',
      poolVersion: 5,
      sourceScope: {
        kind: 'agent',
        organizationId: 'org-1',
        repositoryId: 'repo-a',
        agentId: 'deep-agent',
      },
    },
    {
      id: 'verify-map',
      version: 3,
      tier: 'verify',
      poolId: 'verify-pool',
      poolVersion: 6,
      sourceScope: org,
    },
  ];
  const ownership = new Map<string, TierScopeInventoryEntry>([
    [
      tierScopeInventoryKey('tenant-1', 'deep-map', 2),
      { tenant: 'tenant-1', scope: mappings[0]!.sourceScope },
    ],
    [tierScopeInventoryKey('tenant-1', 'verify-map', 3), { tenant: 'tenant-1', scope: org }],
    [tierScopeInventoryKey('tenant-1', 'repo-b-map', 1), { tenant: 'tenant-1', scope: repoB }],
  ]);
  const input: MutableInput = {
    tenant: 'tenant-1',
    organizationId: 'org-1',
    repositoryId: 'repo-a',
    groups: [{ agentId: 'deep-agent', mappings }],
    ownership,
    inventory: new Map([
      [
        tierScopeModelInventoryKey('deep-alias', 1),
        { modelIdentity: 'deep-model', providerFingerprint: vendorA },
      ],
      [
        tierScopeModelInventoryKey('verify-alias', 1),
        { modelIdentity: 'verify-model', providerFingerprint: vendorB },
      ],
    ]),
    vendorPairs: [{ first: 'deep', second: 'verify' }],
  };
  const storeRows: Record<string, TierReadbackStoreMapping> = {
    'deep-map@2': {
      id: 'deep-map',
      version: 2,
      tierKey: 'deep',
      poolId: 'deep-pool',
      poolVersion: 5,
      members: [{ modelId: 'deep-alias', modelVersion: 1 }],
    },
    'verify-map@3': {
      id: 'verify-map',
      version: 3,
      tierKey: 'verify',
      poolId: 'verify-pool',
      poolVersion: 6,
      members: [{ modelId: 'verify-alias', modelVersion: 1 }],
    },
    'repo-b-map@1': {
      id: 'repo-b-map',
      version: 1,
      tierKey: 'deep',
      poolId: 'other-pool',
      poolVersion: 1,
      members: [{ modelId: 'deep-alias', modelVersion: 1 }],
    },
  };
  const getTierMapping = vi.fn(
    async (_tenant: string, ref: { id: string; version: number }) =>
      storeRows[`${ref.id}@${ref.version}`] ?? null,
  );
  return { input, getTierMapping, storeRows };
}

describe('validateTierReadback scope binding', () => {
  it('binds sibling repositories even when their tier names match', async () => {
    const f = fixture();
    f.input.groups[0]!.mappings[0]!.sourceScope = repoB;
    await expect(
      validateTierReadback(f.input, { getTierMapping: f.getTierMapping }),
    ).rejects.toThrow('Invalid tier mapping readback');
    expect(f.getTierMapping).not.toHaveBeenCalled();
  });

  it('accepts agent-specific pins and an explicitly inherited organization pin, preserving provenance', async () => {
    const f = fixture();
    const result = await validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    expect(result.groups[0]?.agentId).toBe('deep-agent');
    expect(
      result.groups[0]?.mappings.map(({ sourceScope, version }) => [sourceScope, version]),
    ).toEqual([
      [f.input.groups[0]!.mappings[0]!.sourceScope, 2],
      [org, 3],
    ]);
    expect(f.getTierMapping).toHaveBeenCalledTimes(2);
  });

  it('keeps validated scope and store method while reads are in flight', async () => {
    const f = fixture();
    let release!: (row: TierReadbackStoreMapping) => void;
    const pending = new Promise<TierReadbackStoreMapping>((resolve) => {
      release = resolve;
    });
    const replacement = vi.fn(async () => null);
    const store = {
      getTierMapping: vi.fn(function (
        this: unknown,
        tenant: string,
        ref: { id: string; version: number },
      ) {
        expect(this).toBe(store);
        return ref.id === 'deep-map' ? pending : f.getTierMapping(tenant, ref);
      }),
    };
    const original = store.getTierMapping;
    const resultPromise = validateTierReadback(f.input, store);
    Object.assign(f.input, {
      tenant: 'tenant-other',
      organizationId: 'org-other',
      repositoryId: 'repo-other',
    });
    store.getTierMapping = replacement;
    release(f.storeRows['deep-map@2']!);
    const result = await resultPromise;
    expect(original).toHaveBeenCalledTimes(2);
    expect(original).toHaveBeenNthCalledWith(2, 'tenant-1', { id: 'verify-map', version: 3 });
    expect(replacement).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      tenant: 'tenant-1',
      organizationId: 'org-1',
      repositoryId: 'repo-a',
    });
  });

  it('freezes the scope provenance in the returned snapshot', async () => {
    const f = fixture();
    const result = await validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    expect(Object.isFrozen(result.groups[0]!.mappings[0]!.sourceScope)).toBe(true);
  });

  it('validates each agent voting group separately', async () => {
    const f = fixture();
    const secondScope: TierMappingScope = {
      kind: 'agent',
      organizationId: 'org-1',
      repositoryId: 'repo-a',
      agentId: 'review-agent',
    };
    f.input.groups = [
      { agentId: 'deep-agent', mappings: [f.input.groups[0]!.mappings[0]!] },
      {
        agentId: 'review-agent',
        mappings: [
          {
            id: 'review-map',
            version: 1,
            tier: 'deep',
            poolId: 'review-pool',
            poolVersion: 1,
            sourceScope: secondScope,
          },
        ],
      },
    ];
    f.input.vendorPairs = [];
    f.input.ownership.set(tierScopeInventoryKey('tenant-1', 'review-map', 1), {
      tenant: 'tenant-1',
      scope: secondScope,
    });
    f.storeRows['review-map@1'] = {
      id: 'review-map',
      version: 1,
      tierKey: 'deep',
      poolId: 'review-pool',
      poolVersion: 1,
      members: [{ modelId: 'deep-alias', modelVersion: 1 }],
    };
    const result = await validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    expect(result.groups).toHaveLength(2);
  });

  it('rejects an unrelated tenant ownership record before reading', async () => {
    const f = fixture();
    f.input.ownership.set(tierScopeInventoryKey('tenant-1', 'deep-map', 2), {
      tenant: 'tenant-other',
      scope: f.input.groups[0]!.mappings[0]!.sourceScope,
    });
    await expect(
      validateTierReadback(f.input, { getTierMapping: f.getTierMapping }),
    ).rejects.toThrow('Invalid tier mapping readback');
    expect(f.getTierMapping).not.toHaveBeenCalled();
  });

  it('rejects pins from another scope and store records that do not match the exact pin', async () => {
    const f = fixture();
    f.input.groups[0]!.mappings[0]!.sourceScope = {
      kind: 'repository',
      organizationId: 'org-1',
      repositoryId: 'repo-b',
    };
    await expect(
      validateTierReadback(f.input, { getTierMapping: f.getTierMapping }),
    ).rejects.toThrow();
    expect(f.getTierMapping).not.toHaveBeenCalled();

    const g = fixture();
    g.storeRows['deep-map@2'] = { ...g.storeRows['deep-map@2']!, poolVersion: 99 };
    await expect(
      validateTierReadback(g.input, { getTierMapping: g.getTierMapping }),
    ).rejects.toThrow('Invalid tier mapping readback');
  });

  it('rejects canonical alias collisions across fallback members inside one voting group', async () => {
    const f = fixture();
    f.storeRows['deep-map@2'] = {
      ...f.storeRows['deep-map@2']!,
      members: [
        { modelId: 'deep-alias', modelVersion: 1 },
        { modelId: 'verify-alias', modelVersion: 1 },
      ],
    };
    await expect(
      validateTierReadback(f.input, { getTierMapping: f.getTierMapping }),
    ).rejects.toThrow('Invalid independent tier pools');
  });
});
