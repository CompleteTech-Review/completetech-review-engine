import type { TierReadbackSnapshot, TierReadbackTier } from './tier-readback.js';
import {
  projectTierReadbackAuditDiff,
  type TierReadbackAuditTierDiff,
} from './tier-readback-audit-diff.js';
import type {
  TierMappingScope,
  TierScopeReadbackGroup,
  TierScopeReadbackMapping,
  TierScopeReadbackSnapshot,
} from './tier-scope-readback.js';

export interface ScopedTierAuditTierDiff extends TierReadbackAuditTierDiff {
  readonly oldSourceScope: TierMappingScope;
  readonly newSourceScope: TierMappingScope;
  readonly sourceScopeChanged: boolean;
}

export interface ScopedTierAuditGroupDiff {
  readonly agentId: string;
  readonly tiers: readonly ScopedTierAuditTierDiff[];
}

export interface ScopedTierAuditDiff {
  readonly tenant: string;
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly groups: readonly ScopedTierAuditGroupDiff[];
}

const validText = (value: unknown, max = 256): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;
const validVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
const invalid = (): never => {
  throw new TypeError('Invalid scoped tier audit diff');
};

function scopeKey(scope: TierMappingScope): string {
  if (!scope || typeof scope !== 'object') invalid();
  if (scope.kind === 'organization' && validText(scope.organizationId)) {
    return JSON.stringify(['organization', scope.organizationId]);
  }
  if (
    scope.kind === 'repository' &&
    validText(scope.organizationId) &&
    validText(scope.repositoryId)
  ) {
    return JSON.stringify(['repository', scope.organizationId, scope.repositoryId]);
  }
  if (
    scope.kind === 'agent' &&
    validText(scope.organizationId) &&
    validText(scope.repositoryId) &&
    validText(scope.agentId)
  ) {
    return JSON.stringify(['agent', scope.organizationId, scope.repositoryId, scope.agentId]);
  }
  return invalid();
}

function freezeScopeCopy(scope: TierMappingScope): TierMappingScope {
  if (scope.kind === 'organization') {
    return Object.freeze({ kind: 'organization', organizationId: scope.organizationId });
  }
  if (scope.kind === 'repository') {
    return Object.freeze({
      kind: 'repository',
      organizationId: scope.organizationId,
      repositoryId: scope.repositoryId,
    });
  }
  return Object.freeze({
    kind: 'agent',
    organizationId: scope.organizationId,
    repositoryId: scope.repositoryId,
    agentId: scope.agentId,
  });
}

function assertScopeAllowed(
  scope: TierMappingScope,
  organizationId: string,
  repositoryId: string,
  agentId: string,
): void {
  scopeKey(scope);
  const allowed =
    scope.kind === 'organization'
      ? scope.organizationId === organizationId
      : scope.organizationId === organizationId &&
        scope.repositoryId === repositoryId &&
        (scope.kind === 'repository' || scope.agentId === agentId);
  if (!allowed) invalid();
}

const memberKey = (member: TierReadbackTier['members'][number]) =>
  JSON.stringify([
    member.modelId,
    member.modelVersion,
    member.modelIdentity,
    member.providerFingerprint,
  ]);

const sameOrderedMembers = (a: TierReadbackTier, b: TierReadbackTier) =>
  a.members.length === b.members.length &&
  a.members.every((member, index) => memberKey(member) === memberKey(b.members[index]!));

const exactContents = (a: TierReadbackTier, b: TierReadbackTier) =>
  a.tier === b.tier &&
  a.poolId === b.poolId &&
  a.poolVersion === b.poolVersion &&
  sameOrderedMembers(a, b);

interface NormalizedMapping {
  readonly readback: TierReadbackTier;
  readonly sourceScope: TierMappingScope;
  readonly sourceScopeKey: string;
}

interface NormalizedGroup {
  readonly agentId: string;
  readonly mappings: ReadonlyMap<string, NormalizedMapping>;
}

interface NormalizedSnapshot {
  readonly tenant: string;
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly groups: ReadonlyMap<string, NormalizedGroup>;
}

function normalizeMapping(
  mapping: TierScopeReadbackMapping,
  organizationId: string,
  repositoryId: string,
  agentId: string,
): NormalizedMapping {
  if (
    !mapping ||
    !validText(mapping.tier) ||
    !validText(mapping.id) ||
    !validVersion(mapping.version) ||
    !validText(mapping.poolId) ||
    !validVersion(mapping.poolVersion) ||
    !Array.isArray(mapping.members) ||
    mapping.members.length < 1 ||
    mapping.members.length > 128
  ) {
    invalid();
  }
  assertScopeAllowed(mapping.sourceScope, organizationId, repositoryId, agentId);
  const refs = new Set<string>();
  const members = mapping.members.map((member) => {
    if (
      !member ||
      !validText(member.modelId, 200) ||
      !validVersion(member.modelVersion) ||
      !validText(member.modelIdentity) ||
      !validText(member.providerFingerprint, 71) ||
      !/^sha256:[a-f0-9]{64}$/.test(member.providerFingerprint)
    ) {
      invalid();
    }
    const key = JSON.stringify([member.modelId, member.modelVersion]);
    if (refs.has(key)) invalid();
    refs.add(key);
    return {
      modelId: member.modelId,
      modelVersion: member.modelVersion,
      modelIdentity: member.modelIdentity,
      providerFingerprint: member.providerFingerprint,
    };
  });
  const frozenScope = freezeScopeCopy(mapping.sourceScope);
  return {
    readback: {
      tier: mapping.tier,
      mappingId: mapping.id,
      mappingVersion: mapping.version,
      poolId: mapping.poolId,
      poolVersion: mapping.poolVersion,
      members,
    },
    sourceScope: frozenScope,
    sourceScopeKey: scopeKey(frozenScope),
  };
}

function normalizeGroup(
  group: TierScopeReadbackGroup,
  organizationId: string,
  repositoryId: string,
): NormalizedGroup {
  if (
    !group ||
    !validText(group.agentId) ||
    !Array.isArray(group.mappings) ||
    group.mappings.length < 1 ||
    group.mappings.length > 128
  ) {
    invalid();
  }
  const mappings = new Map<string, NormalizedMapping>();
  for (const mapping of group.mappings) {
    const normalized = normalizeMapping(mapping, organizationId, repositoryId, group.agentId);
    if (mappings.has(normalized.readback.tier)) invalid();
    mappings.set(normalized.readback.tier, normalized);
  }
  return { agentId: group.agentId, mappings };
}

function normalizeSnapshot(value: TierScopeReadbackSnapshot): NormalizedSnapshot {
  if (
    !value ||
    !validText(value.tenant) ||
    !validText(value.organizationId) ||
    !validText(value.repositoryId) ||
    !Array.isArray(value.groups) ||
    value.groups.length < 1 ||
    value.groups.length > 128
  ) {
    invalid();
  }
  const groups = new Map<string, NormalizedGroup>();
  for (const group of value.groups) {
    const normalized = normalizeGroup(group, value.organizationId, value.repositoryId);
    if (groups.has(normalized.agentId)) invalid();
    groups.set(normalized.agentId, normalized);
  }
  return {
    tenant: value.tenant,
    organizationId: value.organizationId,
    repositoryId: value.repositoryId,
    groups,
  };
}

function toReadbackSnapshot(tenant: string, group: NormalizedGroup): TierReadbackSnapshot {
  return {
    tenant,
    tiers: [...group.mappings.values()].map((entry) => entry.readback),
  };
}

function assertGlobalPinConsistency(before: NormalizedSnapshot, after: NormalizedSnapshot): void {
  const mappingRevisions = new Map<string, TierReadbackTier>();
  const poolRevisions = new Map<string, TierReadbackTier>();
  for (const snapshot of [before, after]) {
    for (const group of snapshot.groups.values()) {
      for (const entry of group.mappings.values()) {
        const tier = entry.readback;
        const mappingKey = JSON.stringify([tier.mappingId, tier.mappingVersion]);
        const existingMapping = mappingRevisions.get(mappingKey);
        if (existingMapping && !exactContents(existingMapping, tier)) invalid();
        mappingRevisions.set(mappingKey, tier);

        const poolKey = JSON.stringify([tier.poolId, tier.poolVersion]);
        const existingPool = poolRevisions.get(poolKey);
        if (existingPool && !sameOrderedMembers(existingPool, tier)) invalid();
        poolRevisions.set(poolKey, tier);
      }
    }
  }
}

/** Projects two validated scoped tier readback snapshots aligned by agent and tier. */
export function projectScopedTierAuditDiff(
  before: TierScopeReadbackSnapshot,
  after: TierScopeReadbackSnapshot,
): ScopedTierAuditDiff {
  const normalizedBefore = normalizeSnapshot(before);
  const normalizedAfter = normalizeSnapshot(after);
  if (
    normalizedBefore.tenant !== normalizedAfter.tenant ||
    normalizedBefore.organizationId !== normalizedAfter.organizationId ||
    normalizedBefore.repositoryId !== normalizedAfter.repositoryId ||
    normalizedBefore.groups.size !== normalizedAfter.groups.size
  ) {
    invalid();
  }

  for (const agentId of normalizedBefore.groups.keys()) {
    if (!normalizedAfter.groups.has(agentId)) invalid();
  }

  const sortedAgentIds = [...normalizedBefore.groups.keys()].sort();
  const projectedGroups: ScopedTierAuditGroupDiff[] = [];

  for (const agentId of sortedAgentIds) {
    const oldGroup = normalizedBefore.groups.get(agentId)!;
    const newGroup = normalizedAfter.groups.get(agentId)!;
    const groupDiff = projectTierReadbackAuditDiff(
      toReadbackSnapshot(normalizedBefore.tenant, oldGroup),
      toReadbackSnapshot(normalizedAfter.tenant, newGroup),
      { sameMappingScope: true },
    );
    const tiers = groupDiff.tiers.map((tierDiff): ScopedTierAuditTierDiff => {
      const oldMapping = oldGroup.mappings.get(tierDiff.tier)!;
      const newMapping = newGroup.mappings.get(tierDiff.tier)!;
      return Object.freeze({
        ...tierDiff,
        oldSourceScope: oldMapping.sourceScope,
        newSourceScope: newMapping.sourceScope,
        sourceScopeChanged: oldMapping.sourceScopeKey !== newMapping.sourceScopeKey,
      });
    });
    projectedGroups.push(
      Object.freeze({
        agentId,
        tiers: Object.freeze(tiers),
      }),
    );
  }

  assertGlobalPinConsistency(normalizedBefore, normalizedAfter);

  return Object.freeze({
    tenant: normalizedBefore.tenant,
    organizationId: normalizedBefore.organizationId,
    repositoryId: normalizedBefore.repositoryId,
    groups: Object.freeze(projectedGroups),
  });
}
