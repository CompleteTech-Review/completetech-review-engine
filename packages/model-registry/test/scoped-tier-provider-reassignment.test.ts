import { describe, expect, it, vi } from 'vitest';
import {
  tierScopeInventoryKey,
  tierScopeModelInventoryKey,
  validateTierReadback,
  type ScopedTierMappingReference,
  type TierMappingScope,
  type TierReadbackStoreMapping,
  type TierScopeInventoryEntry,
  type TierScopeMappingStore,
  type TierScopeReadbackGroup,
  type TierScopeReadbackInput,
  type TierScopeTrustedModel,
} from '../src/tier-scope-readback.js';

const providerA = `sha256:${'a'.repeat(64)}`;
const providerB = `sha256:${'b'.repeat(64)}`;
const providerC = `sha256:${'c'.repeat(64)}`;
const providerD = `sha256:${'d'.repeat(64)}`;

const orgScope: TierMappingScope = {
  kind: 'organization',
  organizationId: 'org-1',
};

const repoScope: TierMappingScope = {
  kind: 'repository',
  organizationId: 'org-1',
  repositoryId: 'repo-a',
};

const overrideAgentScope: TierMappingScope = {
  kind: 'agent',
  organizationId: 'org-1',
  repositoryId: 'repo-a',
  agentId: 'override-agent',
};

const siblingAgentScope: TierMappingScope = {
  kind: 'agent',
  organizationId: 'org-1',
  repositoryId: 'repo-a',
  agentId: 'sibling-agent',
};

const requiredPairs = [{ first: 'deep', second: 'verifier' }] as const;

type InventoryEntry = readonly [string, TierScopeTrustedModel];

function cloneMap<K, V extends object>(source: ReadonlyMap<K, V>): Map<K, V> {
  return new Map([...source.entries()].map(([key, value]) => [key, { ...value }]));
}

function refKey(id: string, version: number): string {
  return `${id}@${version}`;
}

function createInMemoryStore(
  rowsByTenant: ReadonlyMap<string, ReadonlyMap<string, TierReadbackStoreMapping>>,
) {
  const snapshot = (): Record<string, Record<string, TierReadbackStoreMapping>> =>
    Object.fromEntries(
      [...rowsByTenant.entries()].map(([tenant, rows]) => [
        tenant,
        Object.fromEntries(
          [...rows.entries()].map(([key, row]) => [
            key,
            {
              ...row,
              members: row.members.map((member) => ({ ...member })),
            },
          ]),
        ),
      ]),
    );

  const initialSnapshot = snapshot();
  const getTierMapping = vi.fn(
    async (
      tenant: string,
      reference: { readonly id: string; readonly version: number },
    ): Promise<TierReadbackStoreMapping | null> => {
      const row = rowsByTenant.get(tenant)?.get(refKey(reference.id, reference.version));
      if (!row) return null;
      return {
        ...row,
        members: row.members.map((member) => ({ ...member })),
      };
    },
  );
  const store: TierScopeMappingStore = { getTierMapping };
  return { store, getTierMapping, snapshot, initialSnapshot };
}

function createFixture() {
  // Pinned mappings stay completely fixed across original and reassigned inventories.
  const overrideDeepPin: ScopedTierMappingReference = {
    id: 'deep-override-map',
    version: 2,
    tier: 'deep',
    poolId: 'deep-override-pool',
    poolVersion: 4,
    sourceScope: overrideAgentScope,
  };
  const inheritedVerifierPin: ScopedTierMappingReference = {
    id: 'verifier-repo-map',
    version: 3,
    tier: 'verifier',
    poolId: 'verifier-repo-pool',
    poolVersion: 6,
    sourceScope: repoScope,
  };
  const inheritedDeepPin: ScopedTierMappingReference = {
    id: 'deep-repo-map',
    version: 1,
    tier: 'deep',
    poolId: 'deep-repo-pool',
    poolVersion: 2,
    sourceScope: repoScope,
  };
  const fallbackVerifierPin: ScopedTierMappingReference = {
    id: 'verifier-fallback-repo-map',
    version: 1,
    tier: 'verifier',
    poolId: 'verifier-fallback-repo-pool',
    poolVersion: 5,
    sourceScope: repoScope,
  };
  const siblingDeepPin: ScopedTierMappingReference = {
    id: 'sibling-deep-map',
    version: 1,
    tier: 'deep',
    poolId: 'sibling-deep-pool',
    poolVersion: 1,
    sourceScope: siblingAgentScope,
  };
  const siblingVerifierPin: ScopedTierMappingReference = {
    id: 'sibling-verifier-map',
    version: 1,
    tier: 'verifier',
    poolId: 'sibling-verifier-pool',
    poolVersion: 1,
    sourceScope: orgScope,
  };

  const overrideGroup: TierScopeReadbackInput['groups'][number] = {
    agentId: 'override-agent',
    mappings: [overrideDeepPin, inheritedVerifierPin],
  };
  const fallbackGroup: TierScopeReadbackInput['groups'][number] = {
    agentId: 'inherited-fallback-agent',
    mappings: [inheritedDeepPin, fallbackVerifierPin],
  };
  const siblingGroup: TierScopeReadbackInput['groups'][number] = {
    agentId: 'sibling-agent',
    mappings: [siblingDeepPin, siblingVerifierPin],
  };

  const allPins = [
    overrideDeepPin,
    inheritedVerifierPin,
    inheritedDeepPin,
    fallbackVerifierPin,
    siblingDeepPin,
    siblingVerifierPin,
  ];

  const makeOwnership = (tenant: string): Map<string, TierScopeInventoryEntry> =>
    new Map(
      allPins.map((pin) => [
        tierScopeInventoryKey(tenant, pin.id, pin.version),
        { tenant, scope: { ...pin.sourceScope } },
      ]),
    );

  // Store rows keep identical model IDs and versions across every inventory check.
  const makeTenantRows = (): Map<string, TierReadbackStoreMapping> =>
    new Map<string, TierReadbackStoreMapping>([
      [
        refKey(overrideDeepPin.id, overrideDeepPin.version),
        {
          id: overrideDeepPin.id,
          version: overrideDeepPin.version,
          tierKey: overrideDeepPin.tier,
          poolId: overrideDeepPin.poolId,
          poolVersion: overrideDeepPin.poolVersion,
          members: [{ modelId: 'deep-override-alias', modelVersion: 1 }],
        },
      ],
      [
        refKey(inheritedVerifierPin.id, inheritedVerifierPin.version),
        {
          id: inheritedVerifierPin.id,
          version: inheritedVerifierPin.version,
          tierKey: inheritedVerifierPin.tier,
          poolId: inheritedVerifierPin.poolId,
          poolVersion: inheritedVerifierPin.poolVersion,
          members: [{ modelId: 'verifier-repo-alias', modelVersion: 2 }],
        },
      ],
      [
        refKey(inheritedDeepPin.id, inheritedDeepPin.version),
        {
          id: inheritedDeepPin.id,
          version: inheritedDeepPin.version,
          tierKey: inheritedDeepPin.tier,
          poolId: inheritedDeepPin.poolId,
          poolVersion: inheritedDeepPin.poolVersion,
          members: [{ modelId: 'deep-repo-alias', modelVersion: 1 }],
        },
      ],
      [
        refKey(fallbackVerifierPin.id, fallbackVerifierPin.version),
        {
          id: fallbackVerifierPin.id,
          version: fallbackVerifierPin.version,
          tierKey: fallbackVerifierPin.tier,
          poolId: fallbackVerifierPin.poolId,
          poolVersion: fallbackVerifierPin.poolVersion,
          members: [
            { modelId: 'verifier-primary-alias', modelVersion: 1 },
            { modelId: 'verifier-fallback-alias', modelVersion: 1 },
          ],
        },
      ],
      [
        refKey(siblingDeepPin.id, siblingDeepPin.version),
        {
          id: siblingDeepPin.id,
          version: siblingDeepPin.version,
          tierKey: siblingDeepPin.tier,
          poolId: siblingDeepPin.poolId,
          poolVersion: siblingDeepPin.poolVersion,
          members: [{ modelId: 'sibling-deep-alias', modelVersion: 1 }],
        },
      ],
      [
        refKey(siblingVerifierPin.id, siblingVerifierPin.version),
        {
          id: siblingVerifierPin.id,
          version: siblingVerifierPin.version,
          tierKey: siblingVerifierPin.tier,
          poolId: siblingVerifierPin.poolId,
          poolVersion: siblingVerifierPin.poolVersion,
          members: [{ modelId: 'sibling-verifier-alias', modelVersion: 1 }],
        },
      ],
    ]);

  const baseEntries: InventoryEntry[] = [
    [
      tierScopeModelInventoryKey('deep-override-alias', 1),
      { modelIdentity: 'model-deep-override', providerFingerprint: providerA },
    ],
    [
      tierScopeModelInventoryKey('verifier-repo-alias', 2),
      { modelIdentity: 'model-verifier-repo', providerFingerprint: providerB },
    ],
    [
      tierScopeModelInventoryKey('deep-repo-alias', 1),
      { modelIdentity: 'model-deep-repo', providerFingerprint: providerA },
    ],
    [
      tierScopeModelInventoryKey('verifier-primary-alias', 1),
      { modelIdentity: 'model-verifier-primary', providerFingerprint: providerB },
    ],
    [
      tierScopeModelInventoryKey('verifier-fallback-alias', 1),
      { modelIdentity: 'model-verifier-fallback', providerFingerprint: providerC },
    ],
    [
      tierScopeModelInventoryKey('sibling-deep-alias', 1),
      { modelIdentity: 'model-sibling-deep', providerFingerprint: providerA },
    ],
    [
      tierScopeModelInventoryKey('sibling-verifier-alias', 1),
      { modelIdentity: 'model-sibling-verifier', providerFingerprint: providerD },
    ],
  ];

  const originalInventory = new Map<string, TierScopeTrustedModel>(
    baseEntries.map(([key, value]) => [key, { ...value }]),
  );

  // Two tenants intentionally share identical local org, repo, agent, mapping, pool and model IDs.
  const storeWrapper = createInMemoryStore(
    new Map([
      ['tenant-1', makeTenantRows()],
      ['tenant-2', makeTenantRows()],
    ]),
  );

  const makeInput = (
    tenant: string,
    groups: TierScopeReadbackInput['groups'],
    inventory: ReadonlyMap<string, TierScopeTrustedModel>,
    options?: {
      ownership?: ReadonlyMap<string, TierScopeInventoryEntry>;
      vendorPairs?: TierScopeReadbackInput['vendorPairs'];
    },
  ): TierScopeReadbackInput => ({
    tenant,
    organizationId: 'org-1',
    repositoryId: 'repo-a',
    groups,
    ownership: options?.ownership ?? makeOwnership(tenant),
    inventory,
    vendorPairs: options?.vendorPairs ?? [...requiredPairs],
  });

  return {
    overrideGroup,
    fallbackGroup,
    siblingGroup,
    originalInventory,
    makeOwnership,
    makeInput,
    storeWrapper,
  };
}

function membershipProjection(groups: readonly TierScopeReadbackGroup[]) {
  return groups.map((group) => ({
    agentId: group.agentId,
    mappings: group.mappings.map((mapping) => ({
      id: mapping.id,
      version: mapping.version,
      tier: mapping.tier,
      poolId: mapping.poolId,
      poolVersion: mapping.poolVersion,
      sourceScope: mapping.sourceScope,
      members: mapping.members.map(({ modelId, modelVersion }) => ({ modelId, modelVersion })),
    })),
  }));
}

describe('scoped tier readback provider reassignment', () => {
  it('passes on the original inventory across agent override, inherited repo pools, and unchanged sibling', async () => {
    const f = createFixture();
    const groups = [f.overrideGroup, f.fallbackGroup, f.siblingGroup];

    const snapshot = await validateTierReadback(
      f.makeInput('tenant-1', groups, f.originalInventory),
      f.storeWrapper.store,
    );

    expect(snapshot.tenant).toBe('tenant-1');
    expect(snapshot.groups).toHaveLength(3);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.groups[0]!.mappings[0]!.members[0])).toBe(true);

    // Override agent keeps agent-level deep pin and repository-level verifier pin.
    expect(snapshot.groups[0]!.mappings.map((m) => [m.tier, m.sourceScope.kind])).toEqual([
      ['deep', 'agent'],
      ['verifier', 'repository'],
    ]);
    // Sibling keeps its own distinct provider pair.
    expect(snapshot.groups[2]!.mappings.map((m) => m.members[0]!.providerFingerprint)).toEqual([
      providerA,
      providerD,
    ]);
    expect(f.storeWrapper.snapshot()).toEqual(f.storeWrapper.initialSnapshot);
  });

  it('fails when an updated trusted provider fingerprint collapses an agent override and inherited verifier pool', async () => {
    const f = createFixture();
    const groups = [f.overrideGroup];

    const before = await validateTierReadback(
      f.makeInput('tenant-1', groups, f.originalInventory),
      f.storeWrapper.store,
    );

    // Only the provider fingerprint changes; model IDs, versions, pins and store rows stay fixed.
    const reassignedInventory = cloneMap(f.originalInventory);
    reassignedInventory.set(tierScopeModelInventoryKey('verifier-repo-alias', 2), {
      modelIdentity: 'model-verifier-repo',
      providerFingerprint: providerA,
    });

    await expect(
      validateTierReadback(
        f.makeInput('tenant-1', groups, reassignedInventory),
        f.storeWrapper.store,
      ),
    ).rejects.toThrow('Invalid independent tier pools');

    // Without the independence pair requirement, the same reassigned inventory passes,
    // confirming the failure comes from the independence rule rather than a membership diff.
    const withoutIndependence = await validateTierReadback(
      f.makeInput('tenant-1', groups, reassignedInventory, { vendorPairs: [] }),
      f.storeWrapper.store,
    );
    expect(membershipProjection(withoutIndependence.groups)).toEqual(
      membershipProjection(before.groups),
    );

    // Rereading the original inventory still succeeds and pins in the store are untouched.
    const reread = await validateTierReadback(
      f.makeInput('tenant-1', groups, f.originalInventory),
      f.storeWrapper.store,
    );
    expect(reread).toEqual(before);
    expect(f.storeWrapper.snapshot()).toEqual(f.storeWrapper.initialSnapshot);
  });

  it('fails on a fallback-only provider collision while primaries remain on different providers', async () => {
    const f = createFixture();
    const groups = [f.fallbackGroup];

    const before = await validateTierReadback(
      f.makeInput('tenant-1', groups, f.originalInventory),
      f.storeWrapper.store,
    );
    expect(before.groups[0]!.mappings[0]!.members[0]!.providerFingerprint).toBe(providerA);
    expect(before.groups[0]!.mappings[1]!.members.map((m) => m.providerFingerprint)).toEqual([
      providerB,
      providerC,
    ]);

    const fallbackCollidedInventory = cloneMap(f.originalInventory);
    fallbackCollidedInventory.set(tierScopeModelInventoryKey('verifier-fallback-alias', 1), {
      modelIdentity: 'model-verifier-fallback',
      providerFingerprint: providerA,
    });

    await expect(
      validateTierReadback(
        f.makeInput('tenant-1', groups, fallbackCollidedInventory),
        f.storeWrapper.store,
      ),
    ).rejects.toThrow('Invalid independent tier pools');

    // Rereading the original inventory still succeeds without modifying historical pins.
    const reread = await validateTierReadback(
      f.makeInput('tenant-1', groups, f.originalInventory),
      f.storeWrapper.store,
    );
    expect(reread).toEqual(before);
    expect(f.storeWrapper.snapshot()).toEqual(f.storeWrapper.initialSnapshot);
  });

  it('keeps an unchanged sibling agent valid against the same updated inventory', async () => {
    const f = createFixture();

    const updatedInventory = cloneMap(f.originalInventory);
    updatedInventory.set(tierScopeModelInventoryKey('verifier-repo-alias', 2), {
      modelIdentity: 'model-verifier-repo',
      providerFingerprint: providerA,
    });
    updatedInventory.set(tierScopeModelInventoryKey('verifier-fallback-alias', 1), {
      modelIdentity: 'model-verifier-fallback',
      providerFingerprint: providerA,
    });

    // The combined group fails because override and fallback agents collide on providerA.
    await expect(
      validateTierReadback(
        f.makeInput(
          'tenant-1',
          [f.overrideGroup, f.fallbackGroup, f.siblingGroup],
          updatedInventory,
        ),
        f.storeWrapper.store,
      ),
    ).rejects.toThrow('Invalid independent tier pools');

    // Validating the unchanged sibling alone still succeeds against the same updated inventory.
    const siblingSnapshot = await validateTierReadback(
      f.makeInput('tenant-1', [f.siblingGroup], updatedInventory),
      f.storeWrapper.store,
    );
    expect(siblingSnapshot.groups[0]!.agentId).toBe('sibling-agent');
    expect(
      siblingSnapshot.groups[0]!.mappings.map((m) => m.members[0]!.providerFingerprint),
    ).toEqual([providerA, providerD]);
    expect(f.storeWrapper.snapshot()).toEqual(f.storeWrapper.initialSnapshot);
  });

  it('rejects a missing model identity or empty identity string and leaves the original readable', async () => {
    const f = createFixture();
    const groups = [f.overrideGroup];

    const missingEntryInventory = cloneMap(f.originalInventory);
    missingEntryInventory.delete(tierScopeModelInventoryKey('verifier-repo-alias', 2));

    await expect(
      validateTierReadback(
        f.makeInput('tenant-1', groups, missingEntryInventory),
        f.storeWrapper.store,
      ),
    ).rejects.toThrow('Invalid tier mapping readback');

    const emptyIdentityInventory = cloneMap(f.originalInventory);
    emptyIdentityInventory.set(tierScopeModelInventoryKey('verifier-repo-alias', 2), {
      modelIdentity: '',
      providerFingerprint: providerB,
    });
    const readsBeforeEmpty = f.storeWrapper.getTierMapping.mock.calls.length;

    await expect(
      validateTierReadback(
        f.makeInput('tenant-1', groups, emptyIdentityInventory),
        f.storeWrapper.store,
      ),
    ).rejects.toThrow('Invalid tier mapping readback');
    // Invalid inventory entries are rejected before any store read occurs.
    expect(f.storeWrapper.getTierMapping.mock.calls.length).toBe(readsBeforeEmpty);

    const reread = await validateTierReadback(
      f.makeInput('tenant-1', groups, f.originalInventory),
      f.storeWrapper.store,
    );
    expect(reread.groups[0]!.agentId).toBe('override-agent');
    expect(f.storeWrapper.snapshot()).toEqual(f.storeWrapper.initialSnapshot);
  });

  it('isolates a second tenant sharing identical local IDs from tenant-1 reassignment and ownership', async () => {
    const f = createFixture();
    const groups = [f.overrideGroup, f.fallbackGroup];

    const tenant1Reassigned = cloneMap(f.originalInventory);
    tenant1Reassigned.set(tierScopeModelInventoryKey('verifier-repo-alias', 2), {
      modelIdentity: 'model-verifier-repo',
      providerFingerprint: providerA,
    });

    // tenant-1 fails on its updated inventory.
    await expect(
      validateTierReadback(
        f.makeInput('tenant-1', groups, tenant1Reassigned),
        f.storeWrapper.store,
      ),
    ).rejects.toThrow('Invalid independent tier pools');

    // tenant-2 shares every local org/repo/agent/mapping/pool/model ID, yet remains valid
    // under its own authorized inventory and ownership map.
    const tenant2Snapshot = await validateTierReadback(
      f.makeInput('tenant-2', groups, f.originalInventory),
      f.storeWrapper.store,
    );
    expect(tenant2Snapshot.tenant).toBe('tenant-2');
    expect(tenant2Snapshot.groups).toHaveLength(2);
    expect(
      tenant2Snapshot.groups[0]!.mappings.map((m) => m.members[0]!.providerFingerprint),
    ).toEqual([providerA, providerB]);

    // Passing tenant-1 ownership for a tenant-2 read fails before touching the store.
    const readsBeforeMismatch = f.storeWrapper.getTierMapping.mock.calls.length;
    await expect(
      validateTierReadback(
        f.makeInput('tenant-2', groups, f.originalInventory, {
          ownership: f.makeOwnership('tenant-1'),
        }),
        f.storeWrapper.store,
      ),
    ).rejects.toThrow('Invalid tier mapping readback');
    expect(f.storeWrapper.getTierMapping.mock.calls.length).toBe(readsBeforeMismatch);

    // Rereading tenant-1 with its original inventory still succeeds.
    const tenant1Reread = await validateTierReadback(
      f.makeInput('tenant-1', groups, f.originalInventory),
      f.storeWrapper.store,
    );
    expect(tenant1Reread.tenant).toBe('tenant-1');
    expect(f.storeWrapper.snapshot()).toEqual(f.storeWrapper.initialSnapshot);
  });
});
