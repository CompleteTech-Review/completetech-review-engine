import { describe, expect, it } from 'vitest';
import {
  auditTierFallbackVotes,
  type TierFallbackVoteSelection,
} from '../src/tier-fallback-vote-audit.js';
import {
  tierScopeInventoryKey,
  tierScopeModelInventoryKey,
  validateTierReadback,
  type TierMappingScope,
  type TierReadbackStoreMapping,
  type TierScopeInventoryEntry,
  type TierScopeReadbackInput,
  type TierScopeReadbackSnapshot,
  type TierScopeTrustedModel,
} from '../src/tier-scope-readback.js';
import type { IndependentVendorPair } from '../src/independence.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;

const orgScope: TierMappingScope = { kind: 'organization', organizationId: 'org-1' };
const deepAgentScope: TierMappingScope = {
  kind: 'agent',
  organizationId: 'org-1',
  repositoryId: 'repo-a',
  agentId: 'agent-deep',
};
const peerAgentScope: TierMappingScope = {
  kind: 'agent',
  organizationId: 'org-1',
  repositoryId: 'repo-a',
  agentId: 'agent-peer',
};

interface FixtureOptions {
  readonly deepMembers?: readonly { readonly modelId: string; readonly modelVersion: number }[];
  readonly verifyMembers?: readonly { readonly modelId: string; readonly modelVersion: number }[];
  readonly includePeerGroup?: boolean;
  readonly peerHasVerify?: boolean;
  readonly peerMembers?: readonly { readonly modelId: string; readonly modelVersion: number }[];
  readonly extraInventory?: ReadonlyArray<readonly [string, TierScopeTrustedModel]>;
  readonly vendorPairs?: readonly IndependentVendorPair[];
}

async function createValidatedSnapshot(options: FixtureOptions = {}) {
  const deepMembers = options.deepMembers ?? [
    { modelId: 'deep-primary-alias', modelVersion: 1 },
    { modelId: 'deep-fb-alias-a', modelVersion: 1 },
    { modelId: 'deep-fb-alias-b', modelVersion: 2 },
  ];
  const verifyMembers = options.verifyMembers ?? [
    { modelId: 'verify-primary-alias', modelVersion: 1 },
    { modelId: 'verify-fb-alias', modelVersion: 1 },
  ];
  const peerMembers = options.peerMembers ?? [{ modelId: 'peer-only-alias', modelVersion: 1 }];

  const storeRows: Record<string, TierReadbackStoreMapping> = {
    'deep-map@2': {
      id: 'deep-map',
      version: 2,
      tierKey: 'deep',
      poolId: 'deep-pool',
      poolVersion: 5,
      members: [...deepMembers],
    },
    'verify-map@3': {
      id: 'verify-map',
      version: 3,
      tierKey: 'verify',
      poolId: 'verify-pool',
      poolVersion: 6,
      members: [...verifyMembers],
    },
    'peer-deep-map@4': {
      id: 'peer-deep-map',
      version: 4,
      tierKey: 'deep',
      poolId: 'peer-deep-pool',
      poolVersion: 7,
      members: [...peerMembers],
    },
    'peer-verify-map@1': {
      id: 'peer-verify-map',
      version: 1,
      tierKey: 'verify',
      poolId: 'peer-verify-pool',
      poolVersion: 2,
      members: [{ modelId: 'verify-primary-alias', modelVersion: 1 }],
    },
  };

  const ownership = new Map<string, TierScopeInventoryEntry>([
    [
      tierScopeInventoryKey('tenant-1', 'deep-map', 2),
      { tenant: 'tenant-1', scope: deepAgentScope },
    ],
    [tierScopeInventoryKey('tenant-1', 'verify-map', 3), { tenant: 'tenant-1', scope: orgScope }],
    [
      tierScopeInventoryKey('tenant-1', 'peer-deep-map', 4),
      { tenant: 'tenant-1', scope: peerAgentScope },
    ],
    [
      tierScopeInventoryKey('tenant-1', 'peer-verify-map', 1),
      { tenant: 'tenant-1', scope: peerAgentScope },
    ],
  ]);

  const inventory = new Map<string, TierScopeTrustedModel>([
    [
      tierScopeModelInventoryKey('deep-primary-alias', 1),
      { modelIdentity: 'canonical-deep-1', providerFingerprint: vendorA },
    ],
    [
      tierScopeModelInventoryKey('deep-fb-alias-a', 1),
      { modelIdentity: 'canonical-deep-fb-a', providerFingerprint: vendorA },
    ],
    [
      tierScopeModelInventoryKey('deep-fb-alias-b', 2),
      { modelIdentity: 'canonical-deep-fb-b', providerFingerprint: vendorA },
    ],
    [
      tierScopeModelInventoryKey('verify-primary-alias', 1),
      { modelIdentity: 'canonical-verify-1', providerFingerprint: vendorB },
    ],
    [
      tierScopeModelInventoryKey('verify-fb-alias', 1),
      { modelIdentity: 'canonical-verify-fb-1', providerFingerprint: vendorB },
    ],
    [
      tierScopeModelInventoryKey('peer-only-alias', 1),
      { modelIdentity: 'canonical-peer-1', providerFingerprint: vendorC },
    ],
    ...(options.extraInventory ?? []),
  ]);

  const groups: TierScopeReadbackInput['groups'][number][] = [
    {
      agentId: 'agent-deep',
      mappings: [
        {
          id: 'deep-map',
          version: 2,
          tier: 'deep',
          poolId: 'deep-pool',
          poolVersion: 5,
          sourceScope: deepAgentScope,
        },
        {
          id: 'verify-map',
          version: 3,
          tier: 'verify',
          poolId: 'verify-pool',
          poolVersion: 6,
          sourceScope: orgScope,
        },
      ],
    },
  ];

  if (options.includePeerGroup) {
    const peerMappings = [
      {
        id: 'peer-deep-map',
        version: 4,
        tier: 'deep',
        poolId: 'peer-deep-pool',
        poolVersion: 7,
        sourceScope: peerAgentScope,
      },
      ...(options.peerHasVerify
        ? [
            {
              id: 'peer-verify-map',
              version: 1,
              tier: 'verify',
              poolId: 'peer-verify-pool',
              poolVersion: 2,
              sourceScope: peerAgentScope,
            },
          ]
        : []),
    ];
    groups.push({ agentId: 'agent-peer', mappings: peerMappings });
  }

  const vendorPairs = options.vendorPairs ?? [{ first: 'deep', second: 'verify' }];
  const snapshot = await validateTierReadback(
    {
      tenant: 'tenant-1',
      organizationId: 'org-1',
      repositoryId: 'repo-a',
      groups,
      ownership,
      inventory,
      vendorPairs,
    },
    {
      getTierMapping: async (_tenant, ref) => storeRows[`${ref.id}@${ref.version}`] ?? null,
    },
  );

  return { snapshot, vendorPairs };
}

function defaultSelections(): TierFallbackVoteSelection[] {
  return [
    {
      agentId: 'agent-deep',
      tier: 'deep',
      mappingId: 'deep-map',
      mappingVersion: 2,
      poolId: 'deep-pool',
      poolVersion: 5,
      modelId: 'deep-primary-alias',
      modelVersion: 1,
    },
    {
      agentId: 'agent-deep',
      tier: 'verify',
      mappingId: 'verify-map',
      mappingVersion: 3,
      poolId: 'verify-pool',
      poolVersion: 6,
      modelId: 'verify-fb-alias',
      modelVersion: 1,
    },
  ];
}

describe('auditTierFallbackVotes', () => {
  it('resolves exact primary and fallback positions and canonical identities from a validated snapshot', async () => {
    const { snapshot, vendorPairs } = await createValidatedSnapshot();
    const selections = defaultSelections();

    const audit = auditTierFallbackVotes(snapshot, { selections, vendorPairs });

    expect(audit).toEqual({
      tenant: 'tenant-1',
      organizationId: 'org-1',
      repositoryId: 'repo-a',
      groups: [
        {
          agentId: 'agent-deep',
          votes: [
            {
              agentId: 'agent-deep',
              tier: 'deep',
              mappingId: 'deep-map',
              mappingVersion: 2,
              poolId: 'deep-pool',
              poolVersion: 5,
              sourceScope: deepAgentScope,
              modelId: 'deep-primary-alias',
              modelVersion: 1,
              modelIdentity: 'canonical-deep-1',
              position: 'primary',
              memberIndex: 0,
              fallbackIndex: null,
            },
            {
              agentId: 'agent-deep',
              tier: 'verify',
              mappingId: 'verify-map',
              mappingVersion: 3,
              poolId: 'verify-pool',
              poolVersion: 6,
              sourceScope: orgScope,
              modelId: 'verify-fb-alias',
              modelVersion: 1,
              modelIdentity: 'canonical-verify-fb-1',
              position: 'fallback',
              memberIndex: 1,
              fallbackIndex: 0,
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(audit)).not.toContain(vendorA);
    expect(JSON.stringify(audit)).not.toContain(vendorB);
  });

  it('produces deterministic snapshot ordering and deeply freezes the returned audit', async () => {
    const { snapshot, vendorPairs } = await createValidatedSnapshot();
    const forward = auditTierFallbackVotes(snapshot, {
      selections: defaultSelections(),
      vendorPairs,
    });
    const reversed = auditTierFallbackVotes(snapshot, {
      selections: [...defaultSelections()].reverse(),
      vendorPairs,
    });

    expect(reversed).toEqual(forward);
    expect(Object.isFrozen(forward)).toBe(true);
    expect(Object.isFrozen(forward.groups)).toBe(true);
    expect(Object.isFrozen(forward.groups[0])).toBe(true);
    expect(Object.isFrozen(forward.groups[0]!.votes)).toBe(true);
    expect(Object.isFrozen(forward.groups[0]!.votes[0])).toBe(true);
    expect(Object.isFrozen(forward.groups[0]!.votes[0]!.sourceScope)).toBe(true);
  });

  it('distinguishes identical model names across different versions', async () => {
    const { snapshot, vendorPairs } = await createValidatedSnapshot({
      deepMembers: [
        { modelId: 'shared-model-name', modelVersion: 1 },
        { modelId: 'shared-model-name', modelVersion: 2 },
      ],
      extraInventory: [
        [
          tierScopeModelInventoryKey('shared-model-name', 1),
          { modelIdentity: 'canonical-shared-v1', providerFingerprint: vendorA },
        ],
        [
          tierScopeModelInventoryKey('shared-model-name', 2),
          { modelIdentity: 'canonical-shared-v2', providerFingerprint: vendorA },
        ],
      ],
    });

    const v1Audit = auditTierFallbackVotes(snapshot, {
      selections: [
        {
          ...defaultSelections()[0]!,
          modelId: 'shared-model-name',
          modelVersion: 1,
        },
        defaultSelections()[1]!,
      ],
      vendorPairs,
    });
    expect(v1Audit.groups[0]!.votes[0]).toMatchObject({
      modelId: 'shared-model-name',
      modelVersion: 1,
      modelIdentity: 'canonical-shared-v1',
      position: 'primary',
      memberIndex: 0,
      fallbackIndex: null,
    });

    const v2Audit = auditTierFallbackVotes(snapshot, {
      selections: [
        {
          ...defaultSelections()[0]!,
          modelId: 'shared-model-name',
          modelVersion: 2,
        },
        defaultSelections()[1]!,
      ],
      vendorPairs,
    });
    expect(v2Audit.groups[0]!.votes[0]).toMatchObject({
      modelId: 'shared-model-name',
      modelVersion: 2,
      modelIdentity: 'canonical-shared-v2',
      position: 'fallback',
      memberIndex: 1,
      fallbackIndex: 0,
    });

    expect(() =>
      auditTierFallbackVotes(snapshot, {
        selections: [
          {
            ...defaultSelections()[0]!,
            modelId: 'shared-model-name',
            modelVersion: 3,
          },
          defaultSelections()[1]!,
        ],
        vendorPairs,
      }),
    ).toThrow('Invalid tier fallback vote audit');
  });

  it('tracks exact fallback indices across reordered fallback lists', async () => {
    const first = await createValidatedSnapshot({
      deepMembers: [
        { modelId: 'deep-primary-alias', modelVersion: 1 },
        { modelId: 'deep-fb-alias-a', modelVersion: 1 },
        { modelId: 'deep-fb-alias-b', modelVersion: 2 },
      ],
    });
    const reordered = await createValidatedSnapshot({
      deepMembers: [
        { modelId: 'deep-primary-alias', modelVersion: 1 },
        { modelId: 'deep-fb-alias-b', modelVersion: 2 },
        { modelId: 'deep-fb-alias-a', modelVersion: 1 },
      ],
    });

    const selections: TierFallbackVoteSelection[] = [
      {
        ...defaultSelections()[0]!,
        modelId: 'deep-fb-alias-b',
        modelVersion: 2,
      },
      defaultSelections()[1]!,
    ];

    const firstAudit = auditTierFallbackVotes(first.snapshot, {
      selections,
      vendorPairs: first.vendorPairs,
    });
    const reorderedAudit = auditTierFallbackVotes(reordered.snapshot, {
      selections,
      vendorPairs: reordered.vendorPairs,
    });

    expect(firstAudit.groups[0]!.votes[0]).toMatchObject({
      modelIdentity: 'canonical-deep-fb-b',
      position: 'fallback',
      memberIndex: 2,
      fallbackIndex: 1,
    });
    expect(reorderedAudit.groups[0]!.votes[0]).toMatchObject({
      modelIdentity: 'canonical-deep-fb-b',
      position: 'fallback',
      memberIndex: 1,
      fallbackIndex: 0,
    });
  });

  it('resolves aliases to canonical identities and rejects same-model aliases across tiers via validateIndependentVotes', async () => {
    const { snapshot, vendorPairs } = await createValidatedSnapshot({
      deepMembers: [{ modelId: 'alias-alpha', modelVersion: 1 }],
      verifyMembers: [{ modelId: 'alias-beta', modelVersion: 1 }],
      extraInventory: [
        [
          tierScopeModelInventoryKey('alias-alpha', 1),
          { modelIdentity: 'canonical-alpha', providerFingerprint: vendorA },
        ],
        [
          tierScopeModelInventoryKey('alias-beta', 1),
          { modelIdentity: 'canonical-beta', providerFingerprint: vendorB },
        ],
      ],
    });

    const audit = auditTierFallbackVotes(snapshot, {
      selections: [
        { ...defaultSelections()[0]!, modelId: 'alias-alpha', modelVersion: 1 },
        { ...defaultSelections()[1]!, modelId: 'alias-beta', modelVersion: 1 },
      ],
      vendorPairs,
    });
    expect(audit.groups[0]!.votes.map((v) => v.modelIdentity)).toEqual([
      'canonical-alpha',
      'canonical-beta',
    ]);

    // Simulate a snapshot where two aliases share one canonical model identity across tiers
    // (bypassing validateTierReadback, verifying defense in depth via validateIndependentVotes).
    const aliasedSnapshot: TierScopeReadbackSnapshot = {
      ...snapshot,
      groups: [
        {
          agentId: 'agent-deep',
          mappings: [
            snapshot.groups[0]!.mappings[0]!,
            {
              ...snapshot.groups[0]!.mappings[1]!,
              members: [
                {
                  modelId: 'alias-beta',
                  modelVersion: 1,
                  modelIdentity: 'canonical-alpha',
                  providerFingerprint: vendorB,
                },
              ],
            },
          ],
        },
      ],
    };

    expect(() =>
      auditTierFallbackVotes(aliasedSnapshot, {
        selections: [
          { ...defaultSelections()[0]!, modelId: 'alias-alpha', modelVersion: 1 },
          { ...defaultSelections()[1]!, modelId: 'alias-beta', modelVersion: 1 },
        ],
        vendorPairs,
      }),
    ).toThrow('Invalid independent vote selections');
  });

  it('rejects borrowed selections from another agent group', async () => {
    const { snapshot, vendorPairs } = await createValidatedSnapshot({
      includePeerGroup: true,
      peerHasVerify: true,
    });

    // Using peer-only-alias inside agent-deep's deep tier must fail.
    expect(() =>
      auditTierFallbackVotes(snapshot, {
        selections: [
          { ...defaultSelections()[0]!, modelId: 'peer-only-alias', modelVersion: 1 },
          defaultSelections()[1]!,
          {
            agentId: 'agent-peer',
            tier: 'deep',
            mappingId: 'peer-deep-map',
            mappingVersion: 4,
            poolId: 'peer-deep-pool',
            poolVersion: 7,
            modelId: 'peer-only-alias',
            modelVersion: 1,
          },
          {
            agentId: 'agent-peer',
            tier: 'verify',
            mappingId: 'peer-verify-map',
            mappingVersion: 1,
            poolId: 'peer-verify-pool',
            poolVersion: 2,
            modelId: 'verify-primary-alias',
            modelVersion: 1,
          },
        ],
        vendorPairs,
      }),
    ).toThrow('Invalid tier fallback vote audit');

    // Using peer-deep-map pins under agent-deep must fail.
    expect(() =>
      auditTierFallbackVotes(snapshot, {
        selections: [
          {
            ...defaultSelections()[0]!,
            mappingId: 'peer-deep-map',
            mappingVersion: 4,
            poolId: 'peer-deep-pool',
            poolVersion: 7,
          },
          defaultSelections()[1]!,
          {
            agentId: 'agent-peer',
            tier: 'deep',
            mappingId: 'peer-deep-map',
            mappingVersion: 4,
            poolId: 'peer-deep-pool',
            poolVersion: 7,
            modelId: 'peer-only-alias',
            modelVersion: 1,
          },
          {
            agentId: 'agent-peer',
            tier: 'verify',
            mappingId: 'peer-verify-map',
            mappingVersion: 1,
            poolId: 'peer-verify-pool',
            poolVersion: 2,
            modelId: 'verify-primary-alias',
            modelVersion: 1,
          },
        ],
        vendorPairs,
      }),
    ).toThrow('Invalid tier fallback vote audit');
  });

  it('rejects old mapping, pool, and model revisions', async () => {
    const { snapshot, vendorPairs } = await createValidatedSnapshot();
    const base = defaultSelections();

    const staleVariants: TierFallbackVoteSelection[] = [
      { ...base[0]!, mappingVersion: 1 },
      { ...base[0]!, mappingId: 'deep-map-old' },
      { ...base[0]!, poolVersion: 4 },
      { ...base[0]!, poolId: 'deep-pool-old' },
      { ...base[0]!, modelVersion: 2 },
    ];

    for (const stale of staleVariants) {
      expect(() =>
        auditTierFallbackVotes(snapshot, {
          selections: [stale, base[1]!],
          vendorPairs,
        }),
      ).toThrow('Invalid tier fallback vote audit');
    }
  });

  it('rejects duplicate voting tiers and incomplete required groups', async () => {
    const { snapshot, vendorPairs } = await createValidatedSnapshot({
      includePeerGroup: true,
      peerHasVerify: true,
    });
    const base = defaultSelections();
    const peerSelections: TierFallbackVoteSelection[] = [
      {
        agentId: 'agent-peer',
        tier: 'deep',
        mappingId: 'peer-deep-map',
        mappingVersion: 4,
        poolId: 'peer-deep-pool',
        poolVersion: 7,
        modelId: 'peer-only-alias',
        modelVersion: 1,
      },
      {
        agentId: 'agent-peer',
        tier: 'verify',
        mappingId: 'peer-verify-map',
        mappingVersion: 1,
        poolId: 'peer-verify-pool',
        poolVersion: 2,
        modelId: 'verify-primary-alias',
        modelVersion: 1,
      },
    ];

    // Duplicate voting tier in agent-deep.
    expect(() =>
      auditTierFallbackVotes(snapshot, {
        selections: [
          base[0]!,
          { ...base[0]!, modelId: 'deep-fb-alias-a', modelVersion: 1 },
          base[1]!,
          ...peerSelections,
        ],
        vendorPairs,
      }),
    ).toThrow('Invalid tier fallback vote audit');

    // Missing agent-peer group completely.
    expect(() =>
      auditTierFallbackVotes(snapshot, {
        selections: base,
        vendorPairs,
      }),
    ).toThrow('Invalid tier fallback vote audit');

    // Missing verify tier in agent-deep.
    expect(() =>
      auditTierFallbackVotes(snapshot, {
        selections: [base[0]!, ...peerSelections],
        vendorPairs,
      }),
    ).toThrow('Invalid tier fallback vote audit');
  });

  it('applies vendor pairs only where both tiers exist in a group and allows same model in separate groups', async () => {
    const { snapshot } = await createValidatedSnapshot({
      includePeerGroup: true,
      peerHasVerify: false,
      peerMembers: [{ modelId: 'deep-primary-alias', modelVersion: 1 }],
      vendorPairs: [],
    });

    const audit = auditTierFallbackVotes(snapshot, {
      selections: [
        ...defaultSelections(),
        {
          agentId: 'agent-peer',
          tier: 'deep',
          mappingId: 'peer-deep-map',
          mappingVersion: 4,
          poolId: 'peer-deep-pool',
          poolVersion: 7,
          modelId: 'deep-primary-alias',
          modelVersion: 1,
        },
      ],
      vendorPairs: [{ first: 'deep', second: 'verify' }],
    });

    expect(audit.groups).toHaveLength(2);
    expect(audit.groups[0]!.votes[0]!.modelIdentity).toBe('canonical-deep-1');
    expect(audit.groups[1]!.votes[0]!.modelIdentity).toBe('canonical-deep-1');
  });

  it('rejects applicable vendor pairs that share a provider fingerprint via validateIndependentVotes', async () => {
    const { snapshot, vendorPairs } = await createValidatedSnapshot();
    const sameVendorSnapshot: TierScopeReadbackSnapshot = {
      ...snapshot,
      groups: [
        {
          agentId: 'agent-deep',
          mappings: [
            snapshot.groups[0]!.mappings[0]!,
            {
              ...snapshot.groups[0]!.mappings[1]!,
              members: [
                {
                  ...snapshot.groups[0]!.mappings[1]!.members[1]!,
                  providerFingerprint: vendorA,
                },
              ],
            },
          ],
        },
      ],
    };

    expect(() =>
      auditTierFallbackVotes(sameVendorSnapshot, {
        selections: defaultSelections(),
        vendorPairs,
      }),
    ).toThrow('Invalid independent vote selections');
  });

  it('rejects malformed vendor pairs and tampered snapshot scopes without leaking details', async () => {
    const { snapshot, vendorPairs } = await createValidatedSnapshot();

    expect(() =>
      auditTierFallbackVotes(snapshot, {
        selections: defaultSelections(),
        vendorPairs: [{ first: 'deep', second: 'deep' }],
      }),
    ).toThrow('Invalid tier fallback vote audit');

    const badScopeSnapshot: TierScopeReadbackSnapshot = {
      ...snapshot,
      groups: [
        {
          agentId: 'agent-deep',
          mappings: [
            {
              ...snapshot.groups[0]!.mappings[0]!,
              sourceScope: {
                kind: 'repository',
                organizationId: 'org-1',
                repositoryId: 'repo-other',
              },
            },
            snapshot.groups[0]!.mappings[1]!,
          ],
        },
      ],
    };

    expect(() =>
      auditTierFallbackVotes(badScopeSnapshot, {
        selections: defaultSelections(),
        vendorPairs,
      }),
    ).toThrow('Invalid tier fallback vote audit');
  });
});
