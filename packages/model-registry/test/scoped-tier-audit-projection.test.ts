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
  type TierScopeReadbackSnapshot,
} from '../src/tier-scope-readback.js';
import { projectScopedTierAuditDiff } from '../src/scoped-tier-audit-projection.js';

const fingerprint = (letter: string) => `sha256:${letter.repeat(64)}`;
const orgScope = (organizationId = 'org-1'): TierMappingScope => ({
  kind: 'organization',
  organizationId,
});
const repoScope = (repositoryId = 'repo-a', organizationId = 'org-1'): TierMappingScope => ({
  kind: 'repository',
  organizationId,
  repositoryId,
});
const agentScope = (
  agentId: string,
  repositoryId = 'repo-a',
  organizationId = 'org-1',
): TierMappingScope => ({
  kind: 'agent',
  organizationId,
  repositoryId,
  agentId,
});

interface MappingSpec {
  id: string;
  version: number;
  tier: string;
  poolId: string;
  poolVersion: number;
  sourceScope: TierMappingScope;
  members: Array<{ modelId: string; modelVersion: number; vendor: string }>;
}

interface GroupSpec {
  agentId: string;
  mappings: MappingSpec[];
}

async function readSnapshot(
  groups: GroupSpec[],
  options: { tenant?: string; organizationId?: string; repositoryId?: string } = {},
): Promise<TierScopeReadbackSnapshot> {
  const tenant = options.tenant ?? 'tenant-a';
  const organizationId = options.organizationId ?? 'org-1';
  const repositoryId = options.repositoryId ?? 'repo-a';
  const ownership = new Map<string, TierScopeInventoryEntry>();
  const inventory = new Map<string, { modelIdentity: string; providerFingerprint: string }>();
  const storeRows = new Map<string, TierReadbackStoreMapping>();

  const inputGroups: TierScopeReadbackInput['groups'] = groups.map((group) => {
    const mappings: ScopedTierMappingReference[] = group.mappings.map((mapping) => {
      ownership.set(tierScopeInventoryKey(tenant, mapping.id, mapping.version), {
        tenant,
        scope: mapping.sourceScope,
      });
      storeRows.set(tierScopeInventoryKey(tenant, mapping.id, mapping.version), {
        id: mapping.id,
        version: mapping.version,
        tierKey: mapping.tier,
        poolId: mapping.poolId,
        poolVersion: mapping.poolVersion,
        members: mapping.members.map(({ modelId, modelVersion }) => ({ modelId, modelVersion })),
      });
      for (const member of mapping.members) {
        inventory.set(tierScopeModelInventoryKey(member.modelId, member.modelVersion), {
          modelIdentity: `identity:${member.modelId}@${member.modelVersion}`,
          providerFingerprint: fingerprint(member.vendor),
        });
      }
      return {
        id: mapping.id,
        version: mapping.version,
        tier: mapping.tier,
        poolId: mapping.poolId,
        poolVersion: mapping.poolVersion,
        sourceScope: mapping.sourceScope,
      };
    });
    return { agentId: group.agentId, mappings };
  });

  const getTierMapping = vi.fn(
    async (requestedTenant: string, ref: { readonly id: string; readonly version: number }) =>
      storeRows.get(tierScopeInventoryKey(requestedTenant, ref.id, ref.version)) ?? null,
  );

  return validateTierReadback(
    {
      tenant,
      organizationId,
      repositoryId,
      groups: inputGroups,
      ownership,
      inventory,
      vendorPairs: [],
    },
    { getTierMapping },
  );
}

describe('projectScopedTierAuditDiff', () => {
  it('surfaces organization inheritance changing to a repository assignment even when models stay unchanged', async () => {
    const sharedMembers = [
      { modelId: 'deep-primary', modelVersion: 1, vendor: 'a' },
      { modelId: 'deep-fallback', modelVersion: 1, vendor: 'b' },
    ];
    const before = await readSnapshot([
      {
        agentId: 'reviewer',
        mappings: [
          {
            id: 'org-deep-map',
            version: 1,
            tier: 'deep',
            poolId: 'deep-pool',
            poolVersion: 1,
            sourceScope: orgScope(),
            members: sharedMembers,
          },
        ],
      },
    ]);
    const after = await readSnapshot([
      {
        agentId: 'reviewer',
        mappings: [
          {
            id: 'repo-deep-map',
            version: 1,
            tier: 'deep',
            poolId: 'deep-pool',
            poolVersion: 1,
            sourceScope: repoScope(),
            members: sharedMembers,
          },
        ],
      },
    ]);

    const diff = projectScopedTierAuditDiff(before, after);
    const tier = diff.groups[0]!.tiers[0]!;

    expect(diff.tenant).toBe('tenant-a');
    expect(diff.organizationId).toBe('org-1');
    expect(diff.repositoryId).toBe('repo-a');
    expect(diff.groups[0]!.agentId).toBe('reviewer');
    expect(tier.tier).toBe('deep');
    expect(tier.membership).toBe('unchanged');
    expect(tier.primary.changed).toBe(false);
    expect(tier.revisionOnly).toBe(true);
    expect(tier.sourceScopeChanged).toBe(true);
    expect(tier.oldSourceScope).toEqual(orgScope());
    expect(tier.newSourceScope).toEqual(repoScope());
    expect(JSON.stringify(diff)).not.toContain('providerFingerprint');
    expect(JSON.stringify(diff)).not.toContain(fingerprint('a'));
    expect(JSON.stringify(diff)).not.toContain(fingerprint('b'));
    expect(Object.isFrozen(diff)).toBe(true);
    expect(Object.isFrozen(diff.groups)).toBe(true);
    expect(Object.isFrozen(tier)).toBe(true);
    expect(Object.isFrozen(tier.oldSourceScope)).toBe(true);
    expect(Object.isFrozen(tier.newSourceScope)).toBe(true);
  });

  it('surfaces an agent override changing membership and sourceScope', async () => {
    const before = await readSnapshot([
      {
        agentId: 'verifier-agent',
        mappings: [
          {
            id: 'repo-verify-map',
            version: 1,
            tier: 'verifier',
            poolId: 'repo-verify-pool',
            poolVersion: 1,
            sourceScope: repoScope(),
            members: [{ modelId: 'verify-old', modelVersion: 1, vendor: 'c' }],
          },
        ],
      },
    ]);
    const after = await readSnapshot([
      {
        agentId: 'verifier-agent',
        mappings: [
          {
            id: 'agent-verify-map',
            version: 1,
            tier: 'verifier',
            poolId: 'agent-verify-pool',
            poolVersion: 1,
            sourceScope: agentScope('verifier-agent'),
            members: [
              { modelId: 'verify-new', modelVersion: 2, vendor: 'd' },
              { modelId: 'verify-fb', modelVersion: 1, vendor: 'e' },
            ],
          },
        ],
      },
    ]);

    const diff = projectScopedTierAuditDiff(before, after);
    const tier = diff.groups[0]!.tiers[0]!;

    expect(tier.sourceScopeChanged).toBe(true);
    expect(tier.oldSourceScope).toEqual(repoScope());
    expect(tier.newSourceScope).toEqual(agentScope('verifier-agent'));
    expect(tier.membership).toBe('changed');
    expect(tier.primary).toEqual({
      changed: true,
      old: { modelId: 'verify-old', modelVersion: 1, modelIdentity: 'identity:verify-old@1' },
      new: { modelId: 'verify-new', modelVersion: 2, modelIdentity: 'identity:verify-new@2' },
    });
    expect(tier.fallbacks.added).toEqual([
      { modelId: 'verify-fb', modelVersion: 1, modelIdentity: 'identity:verify-fb@1' },
    ]);
    expect(tier.revisionOnly).toBe(false);
  });

  it('aligns sibling agents that use identical tier names independently', async () => {
    const before = await readSnapshot([
      {
        agentId: 'agent-alpha',
        mappings: [
          {
            id: 'alpha-deep',
            version: 1,
            tier: 'deep',
            poolId: 'alpha-pool',
            poolVersion: 1,
            sourceScope: agentScope('agent-alpha'),
            members: [{ modelId: 'alpha-m1', modelVersion: 1, vendor: 'a' }],
          },
          {
            id: 'shared-router',
            version: 1,
            tier: 'router',
            poolId: 'router-pool',
            poolVersion: 1,
            sourceScope: orgScope(),
            members: [{ modelId: 'router-m1', modelVersion: 1, vendor: 'b' }],
          },
        ],
      },
      {
        agentId: 'agent-beta',
        mappings: [
          {
            id: 'beta-deep',
            version: 1,
            tier: 'deep',
            poolId: 'beta-pool',
            poolVersion: 1,
            sourceScope: agentScope('agent-beta'),
            members: [{ modelId: 'beta-m1', modelVersion: 1, vendor: 'c' }],
          },
          {
            id: 'shared-router',
            version: 1,
            tier: 'router',
            poolId: 'router-pool',
            poolVersion: 1,
            sourceScope: orgScope(),
            members: [{ modelId: 'router-m1', modelVersion: 1, vendor: 'b' }],
          },
        ],
      },
    ]);
    const after = await readSnapshot([
      {
        agentId: 'agent-alpha',
        mappings: [
          {
            id: 'alpha-deep',
            version: 2,
            tier: 'deep',
            poolId: 'alpha-pool',
            poolVersion: 2,
            sourceScope: agentScope('agent-alpha'),
            members: [{ modelId: 'alpha-m2', modelVersion: 1, vendor: 'a' }],
          },
          {
            id: 'shared-router',
            version: 1,
            tier: 'router',
            poolId: 'router-pool',
            poolVersion: 1,
            sourceScope: orgScope(),
            members: [{ modelId: 'router-m1', modelVersion: 1, vendor: 'b' }],
          },
        ],
      },
      {
        agentId: 'agent-beta',
        mappings: [
          {
            id: 'beta-deep',
            version: 1,
            tier: 'deep',
            poolId: 'beta-pool',
            poolVersion: 1,
            sourceScope: agentScope('agent-beta'),
            members: [{ modelId: 'beta-m1', modelVersion: 1, vendor: 'c' }],
          },
          {
            id: 'shared-router',
            version: 1,
            tier: 'router',
            poolId: 'router-pool',
            poolVersion: 1,
            sourceScope: orgScope(),
            members: [{ modelId: 'router-m1', modelVersion: 1, vendor: 'b' }],
          },
        ],
      },
    ]);

    const diff = projectScopedTierAuditDiff(before, after);
    expect(diff.groups.map((group) => group.agentId)).toEqual(['agent-alpha', 'agent-beta']);

    const alphaDeep = diff.groups[0]!.tiers.find((tier) => tier.tier === 'deep')!;
    const betaDeep = diff.groups[1]!.tiers.find((tier) => tier.tier === 'deep')!;
    const alphaRouter = diff.groups[0]!.tiers.find((tier) => tier.tier === 'router')!;
    const betaRouter = diff.groups[1]!.tiers.find((tier) => tier.tier === 'router')!;

    expect(alphaDeep.membership).toBe('changed');
    expect(alphaDeep.sourceScopeChanged).toBe(false);
    expect(betaDeep.membership).toBe('unchanged');
    expect(betaDeep.sourceScopeChanged).toBe(false);
    expect(alphaRouter.membership).toBe('unchanged');
    expect(betaRouter.membership).toBe('unchanged');
    expect(JSON.stringify(diff)).not.toContain('providerFingerprint');
  });

  it('produces identical output when groups and mappings arrive in reversed order', async () => {
    const groups: GroupSpec[] = [
      {
        agentId: 'agent-a',
        mappings: [
          {
            id: 'a-deep',
            version: 1,
            tier: 'deep',
            poolId: 'a-deep-pool',
            poolVersion: 1,
            sourceScope: orgScope(),
            members: [{ modelId: 'm1', modelVersion: 1, vendor: 'a' }],
          },
          {
            id: 'a-router',
            version: 1,
            tier: 'router',
            poolId: 'a-router-pool',
            poolVersion: 1,
            sourceScope: repoScope(),
            members: [{ modelId: 'm2', modelVersion: 1, vendor: 'b' }],
          },
        ],
      },
      {
        agentId: 'agent-b',
        mappings: [
          {
            id: 'b-deep',
            version: 1,
            tier: 'deep',
            poolId: 'b-deep-pool',
            poolVersion: 1,
            sourceScope: agentScope('agent-b'),
            members: [{ modelId: 'm3', modelVersion: 1, vendor: 'c' }],
          },
        ],
      },
    ];
    const before = await readSnapshot(groups);
    const after = await readSnapshot(
      groups.map((group) => ({
        ...group,
        mappings: group.mappings.map((mapping) => ({
          ...mapping,
          version: 2,
          sourceScope: mapping.tier === 'deep' ? repoScope() : mapping.sourceScope,
        })),
      })),
    );

    const canonical = projectScopedTierAuditDiff(before, after);
    const reversedBefore: TierScopeReadbackSnapshot = {
      ...before,
      groups: [...before.groups].reverse().map((group) => ({
        ...group,
        mappings: [...group.mappings].reverse(),
      })),
    };
    const reversedAfter: TierScopeReadbackSnapshot = {
      ...after,
      groups: [...after.groups].reverse().map((group) => ({
        ...group,
        mappings: [...group.mappings].reverse(),
      })),
    };

    expect(projectScopedTierAuditDiff(reversedBefore, reversedAfter)).toEqual(canonical);
    expect(canonical.groups.map((group) => group.agentId)).toEqual(['agent-a', 'agent-b']);
    expect(canonical.groups[0]!.tiers.map((tier) => tier.tier)).toEqual(['deep', 'router']);
  });

  it('rejects cross-repository, cross-organization, cross-tenant, and missing-group snapshots', async () => {
    const baseGroups: GroupSpec[] = [
      {
        agentId: 'agent-a',
        mappings: [
          {
            id: 'a-deep',
            version: 1,
            tier: 'deep',
            poolId: 'a-deep-pool',
            poolVersion: 1,
            sourceScope: orgScope(),
            members: [{ modelId: 'm1', modelVersion: 1, vendor: 'a' }],
          },
        ],
      },
    ];
    const before = await readSnapshot(baseGroups);
    const otherRepo = await readSnapshot(baseGroups, { repositoryId: 'repo-b' });
    const otherOrg = await readSnapshot(
      [
        {
          agentId: 'agent-a',
          mappings: [{ ...baseGroups[0]!.mappings[0]!, sourceScope: orgScope('org-2') }],
        },
      ],
      { organizationId: 'org-2' },
    );
    const otherTenant = await readSnapshot(baseGroups, { tenant: 'tenant-b' });
    const extraGroup = await readSnapshot([
      ...baseGroups,
      {
        agentId: 'agent-b',
        mappings: [
          {
            id: 'b-deep',
            version: 1,
            tier: 'deep',
            poolId: 'b-deep-pool',
            poolVersion: 1,
            sourceScope: agentScope('agent-b'),
            members: [{ modelId: 'm2', modelVersion: 1, vendor: 'b' }],
          },
        ],
      },
    ]);

    expect(() => projectScopedTierAuditDiff(before, otherRepo)).toThrow(TypeError);
    expect(() => projectScopedTierAuditDiff(before, otherOrg)).toThrow(TypeError);
    expect(() => projectScopedTierAuditDiff(before, otherTenant)).toThrow(TypeError);
    expect(() => projectScopedTierAuditDiff(before, extraGroup)).toThrow(TypeError);
    expect(() => projectScopedTierAuditDiff(extraGroup, before)).toThrow(TypeError);
  });

  it('preserves conflicting pin rejection within a group and across sibling agents', async () => {
    const before = await readSnapshot([
      {
        agentId: 'agent-a',
        mappings: [
          {
            id: 'shared-map',
            version: 1,
            tier: 'deep',
            poolId: 'shared-pool',
            poolVersion: 1,
            sourceScope: orgScope(),
            members: [{ modelId: 'm1', modelVersion: 1, vendor: 'a' }],
          },
        ],
      },
    ]);
    const conflictingSameGroup = await readSnapshot([
      {
        agentId: 'agent-a',
        mappings: [
          {
            id: 'shared-map',
            version: 1,
            tier: 'deep',
            poolId: 'shared-pool',
            poolVersion: 1,
            sourceScope: orgScope(),
            members: [{ modelId: 'm2', modelVersion: 1, vendor: 'a' }],
          },
        ],
      },
    ]);

    expect(() => projectScopedTierAuditDiff(before, conflictingSameGroup)).toThrow(
      'Invalid tier readback audit diff',
    );

    const agentASnapshot = await readSnapshot([
      {
        agentId: 'agent-a',
        mappings: [
          {
            id: 'shared-map',
            version: 1,
            tier: 'deep',
            poolId: 'shared-pool',
            poolVersion: 1,
            sourceScope: orgScope(),
            members: [{ modelId: 'm1', modelVersion: 1, vendor: 'a' }],
          },
        ],
      },
    ]);
    const agentBSnapshot = await readSnapshot([
      {
        agentId: 'agent-b',
        mappings: [
          {
            id: 'shared-map',
            version: 1,
            tier: 'deep',
            poolId: 'shared-pool',
            poolVersion: 1,
            sourceScope: orgScope(),
            members: [{ modelId: 'm2', modelVersion: 1, vendor: 'a' }],
          },
        ],
      },
    ]);
    const conflictingAcrossAgents: TierScopeReadbackSnapshot = {
      ...agentASnapshot,
      groups: [...agentASnapshot.groups, ...agentBSnapshot.groups],
    };

    expect(() =>
      projectScopedTierAuditDiff(conflictingAcrossAgents, conflictingAcrossAgents),
    ).toThrow(TypeError);
  });

  it('rejects a sourceScope that does not match the snapshot organization, repository, or agent', async () => {
    const before = await readSnapshot([
      {
        agentId: 'agent-a',
        mappings: [
          {
            id: 'a-deep',
            version: 1,
            tier: 'deep',
            poolId: 'a-deep-pool',
            poolVersion: 1,
            sourceScope: agentScope('agent-a'),
            members: [{ modelId: 'm1', modelVersion: 1, vendor: 'a' }],
          },
        ],
      },
    ]);
    const wrongAgentScope: TierScopeReadbackSnapshot = {
      ...before,
      groups: [
        {
          ...before.groups[0]!,
          mappings: [
            {
              ...before.groups[0]!.mappings[0]!,
              sourceScope: agentScope('other-agent'),
            },
          ],
        },
      ],
    };

    expect(() => projectScopedTierAuditDiff(before, wrongAgentScope)).toThrow(
      'Invalid scoped tier audit diff',
    );
  });
});
