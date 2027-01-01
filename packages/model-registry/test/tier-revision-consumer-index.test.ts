import { describe, expect, it, vi } from 'vitest';
import {
  buildTierRevisionConsumerIndex,
  type TierRevisionConsumerIndex,
} from '../src/tier-revision-consumer-index.js';
import {
  tierScopeInventoryKey,
  tierScopeModelInventoryKey,
  validateTierReadback,
  type TierMappingScope,
  type TierScopeReadbackInput,
  type TierReadbackStoreMapping,
} from '../src/tier-scope-readback.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;
const org: TierMappingScope = { kind: 'organization', organizationId: 'org-1' };
const agentScope = (agentId: string): TierMappingScope => ({
  kind: 'agent',
  organizationId: 'org-1',
  repositoryId: 'repo-1',
  agentId,
});

function fixture() {
  const map = (
    id: string,
    version: number,
    tier: string,
    poolId: string,
    poolVersion: number,
    sourceScope: TierMappingScope,
  ) => ({ id, version, tier, poolId, poolVersion, sourceScope });
  const shared = map('shared', 4, 'standard', 'shared-pool', 8, org);
  const sharedNext = map('shared', 5, 'standard', 'shared-pool-next', 9, org);
  const override = map('override', 2, 'deep', 'deep-pool', 3, agentScope('agent-a'));
  const otherOverride = map('other-override', 1, 'deep', 'other-pool', 1, agentScope('agent-b'));
  const refs = [shared, sharedNext, override, otherOverride];
  const rows: Record<string, TierReadbackStoreMapping> = {
    'shared@4': {
      id: 'shared',
      version: 4,
      tierKey: 'standard',
      poolId: 'shared-pool',
      poolVersion: 8,
      members: [
        { modelId: 'model-x', modelVersion: 1 },
        { modelId: 'model-z', modelVersion: 2 },
      ],
    },
    'shared@5': {
      id: 'shared',
      version: 5,
      tierKey: 'standard',
      poolId: 'shared-pool-next',
      poolVersion: 9,
      members: [{ modelId: 'model-w', modelVersion: 1 }],
    },
    'override@2': {
      id: 'override',
      version: 2,
      tierKey: 'deep',
      poolId: 'deep-pool',
      poolVersion: 3,
      members: [{ modelId: 'model-y', modelVersion: 1 }],
    },
    'other-override@1': {
      id: 'other-override',
      version: 1,
      tierKey: 'deep',
      poolId: 'other-pool',
      poolVersion: 1,
      members: [{ modelId: 'model-x', modelVersion: 2 }],
    },
  };
  const input: TierScopeReadbackInput = {
    tenant: 'tenant-1',
    organizationId: 'org-1',
    repositoryId: 'repo-1',
    groups: [
      { agentId: 'agent-a', mappings: [shared, override] },
      { agentId: 'agent-b', mappings: [shared, otherOverride] },
      { agentId: 'agent-c', mappings: [sharedNext] },
    ],
    ownership: new Map(
      refs.map((pin) => [
        tierScopeInventoryKey('tenant-1', pin.id, pin.version),
        { tenant: 'tenant-1', scope: pin.sourceScope },
      ]),
    ),
    inventory: new Map([
      [
        tierScopeModelInventoryKey('model-x', 1),
        { modelIdentity: 'identity-x1', providerFingerprint: vendorA },
      ],
      [
        tierScopeModelInventoryKey('model-x', 2),
        { modelIdentity: 'identity-x2', providerFingerprint: vendorA },
      ],
      [
        tierScopeModelInventoryKey('model-y', 1),
        { modelIdentity: 'identity-y1', providerFingerprint: vendorB },
      ],
      [
        tierScopeModelInventoryKey('model-z', 2),
        { modelIdentity: 'identity-z2', providerFingerprint: vendorC },
      ],
      [
        tierScopeModelInventoryKey('model-w', 1),
        { modelIdentity: 'identity-w1', providerFingerprint: vendorC },
      ],
    ]),
    vendorPairs: [],
  };
  const getTierMapping = vi.fn(
    async (_tenant: string, ref: { id: string; version: number }) =>
      rows[`${ref.id}@${ref.version}`] ?? null,
  );
  return { input, rows, getTierMapping };
}

const expanded = (index: TierRevisionConsumerIndex) => {
  const result: string[] = [];
  for (const mapping of index.mappings) {
    for (const consumer of mapping.consumers) {
      result.push(
        `${consumer.agentId}|${mapping.mappingId}@${mapping.mappingVersion}|${consumer.tier}|${consumer.memberIndex}`,
      );
    }
  }
  return result.sort();
};

describe('tier revision consumer index', () => {
  it('indexes shared inherited pins, agent overrides, exact model revisions and pool positions', async () => {
    const f = fixture();
    const snapshot = await validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    const index = buildTierRevisionConsumerIndex(snapshot);
    expect(
      index.mappings.find((item) => item.mappingId === 'shared')?.consumers.map((c) => c.agentId),
    ).toEqual(['agent-a', 'agent-a', 'agent-b', 'agent-b']);
    expect(index.mappings.map((item) => `${item.mappingId}@${item.mappingVersion}`).sort()).toEqual(
      ['other-override@1', 'override@2', 'shared@4', 'shared@5'],
    );
    expect(
      index.models.filter((item) => item.modelId === 'model-x').map((item) => item.modelVersion),
    ).toEqual([1, 2]);
    expect(index.models.find((item) => item.modelId === 'model-z')?.consumers[0]).toMatchObject({
      agentId: 'agent-a',
      tier: 'standard',
      poolId: 'shared-pool',
      poolVersion: 8,
      position: 'fallback',
      memberIndex: 1,
      sourceScope: org,
    });
    expect(
      index.models
        .find((item) => item.modelId === 'model-x' && item.modelVersion === 1)
        ?.consumers.map((c) => c.agentId),
    ).toEqual(['agent-a', 'agent-b']);
    expect(Object.isFrozen(index.models[0]?.consumers)).toBe(true);
  });

  it('expands to exactly the forward mapping and model memberships', async () => {
    const f = fixture();
    const snapshot = await validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    const index = buildTierRevisionConsumerIndex(snapshot);
    const forward: string[] = [];
    for (const group of snapshot.groups)
      for (const mapping of group.mappings) {
        mapping.members.forEach((member, memberIndex) =>
          forward.push(
            `${group.agentId}|${mapping.id}@${mapping.version}|${mapping.tier}|${memberIndex}`,
          ),
        );
      }
    expect(expanded(index)).toEqual(forward.sort());
    const reverseModelMemberships = index.models
      .flatMap((model) =>
        model.consumers.map(
          (c) =>
            `${c.agentId}|${c.mappingId}@${c.mappingVersion}|${c.tier}|${c.memberIndex}|${model.modelId}@${model.modelVersion}`,
        ),
      )
      .sort();
    const forwardModelMemberships = snapshot.groups
      .flatMap((group) =>
        group.mappings.flatMap((mapping) =>
          mapping.members.map(
            (member, memberIndex) =>
              `${group.agentId}|${mapping.id}@${mapping.version}|${mapping.tier}|${memberIndex}|${member.modelId}@${member.modelVersion}`,
          ),
        ),
      )
      .sort();
    expect(reverseModelMemberships).toEqual(forwardModelMemberships);
  });

  it('rejects aliases that violate the existing per-agent independence rule', async () => {
    const f = fixture();
    f.rows['override@2'] = {
      ...f.rows['override@2']!,
      members: [{ modelId: 'alias-y', modelVersion: 1 }],
    };
    const input = {
      ...f.input,
      inventory: new Map(f.input.inventory).set(tierScopeModelInventoryKey('alias-y', 1), {
        modelIdentity: 'identity-x1',
        providerFingerprint: vendorB,
      }),
    };
    await expect(validateTierReadback(input, { getTierMapping: f.getTierMapping })).rejects.toThrow(
      'Invalid independent tier pools',
    );
  });

  it('rejects invalid ownership before any store read', async () => {
    const f = fixture();
    const ownership = new Map(f.input.ownership);
    ownership.delete(tierScopeInventoryKey('tenant-1', 'shared', 4));
    await expect(
      validateTierReadback({ ...f.input, ownership }, { getTierMapping: f.getTierMapping }),
    ).rejects.toThrow('Invalid tier mapping readback');
    expect(f.getTierMapping).not.toHaveBeenCalled();
  });

  it('refuses conflicting repeated pins and model revision inventory in a supplied snapshot', async () => {
    const f = fixture();
    const snapshot = await validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    const groups = [...snapshot.groups];
    const first = groups[0]!;
    const second = groups[1]!;
    const changedMapping = { ...second.mappings[0]!, poolVersion: 99 };
    const conflicting = {
      ...snapshot,
      groups: [first, { ...second, mappings: [changedMapping, ...second.mappings.slice(1)] }],
    };
    expect(() => buildTierRevisionConsumerIndex(conflicting)).toThrow(
      'Invalid tier revision consumer index',
    );

    const third = groups[2]!;
    const changedMember = {
      ...third.mappings[0]!,
      members: [
        {
          ...third.mappings[0]!.members[0]!,
          modelId: 'model-x',
          modelVersion: 1,
          modelIdentity: 'different-identity',
        },
      ],
    };
    const conflictingModel = {
      ...snapshot,
      groups: [first, second, { ...third, mappings: [changedMember] }],
    };
    expect(() => buildTierRevisionConsumerIndex(conflictingModel)).toThrow(
      'Invalid tier revision consumer index',
    );
  });
});
