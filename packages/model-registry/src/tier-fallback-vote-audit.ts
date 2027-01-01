import {
  validateIndependentVotes,
  type IndependentVendorPair,
  type IndependentVoteSelection,
} from './independence.js';
import type {
  TierMappingScope,
  TierScopeReadbackGroup,
  TierScopeReadbackMapping,
  TierScopeReadbackSnapshot,
} from './tier-scope-readback.js';

export interface TierFallbackVoteSelection {
  readonly agentId: string;
  readonly tier: string;
  readonly mappingId: string;
  readonly mappingVersion: number;
  readonly poolId: string;
  readonly poolVersion: number;
  readonly modelId: string;
  readonly modelVersion: number;
}

export interface TierFallbackVoteAuditInput {
  readonly selections: readonly TierFallbackVoteSelection[];
  readonly vendorPairs: readonly IndependentVendorPair[];
}

export type TierFallbackVotePosition = 'primary' | 'fallback';

export interface AuditedTierFallbackVote {
  readonly agentId: string;
  readonly tier: string;
  readonly mappingId: string;
  readonly mappingVersion: number;
  readonly poolId: string;
  readonly poolVersion: number;
  readonly sourceScope: TierMappingScope;
  readonly modelId: string;
  readonly modelVersion: number;
  readonly modelIdentity: string;
  readonly position: TierFallbackVotePosition;
  readonly memberIndex: number;
  readonly fallbackIndex: number | null;
}

export interface AuditedTierFallbackVoteGroup {
  readonly agentId: string;
  readonly votes: readonly AuditedTierFallbackVote[];
}

export interface TierFallbackVoteAudit {
  readonly tenant: string;
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly groups: readonly AuditedTierFallbackVoteGroup[];
}

const MAX_GROUPS = 128;
const MAX_MAPPINGS_PER_GROUP = 128;
const MAX_MEMBERS_PER_MAPPING = 128;
const MAX_SELECTIONS = MAX_GROUPS * MAX_MAPPINGS_PER_GROUP;
const MAX_VENDOR_PAIRS = 128;

const validText = (value: unknown, max = 256): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;
const validVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
const validFingerprint = (value: unknown): value is string =>
  validText(value, 71) && /^sha256:[a-f0-9]{64}$/.test(value);

function fail(): never {
  throw new TypeError('Invalid tier fallback vote audit');
}

function copyScope(
  scope: TierMappingScope,
  organizationId: string,
  repositoryId: string,
  agentId: string,
): TierMappingScope {
  if (!scope || typeof scope !== 'object') fail();
  if (scope.kind === 'organization') {
    if (!validText(scope.organizationId) || scope.organizationId !== organizationId) fail();
    return Object.freeze({ kind: 'organization', organizationId: scope.organizationId });
  }
  if (scope.kind === 'repository') {
    if (
      !validText(scope.organizationId) ||
      !validText(scope.repositoryId) ||
      scope.organizationId !== organizationId ||
      scope.repositoryId !== repositoryId
    )
      fail();
    return Object.freeze({
      kind: 'repository',
      organizationId: scope.organizationId,
      repositoryId: scope.repositoryId,
    });
  }
  if (scope.kind === 'agent') {
    if (
      !validText(scope.organizationId) ||
      !validText(scope.repositoryId) ||
      !validText(scope.agentId) ||
      scope.organizationId !== organizationId ||
      scope.repositoryId !== repositoryId ||
      scope.agentId !== agentId
    )
      fail();
    return Object.freeze({
      kind: 'agent',
      organizationId: scope.organizationId,
      repositoryId: scope.repositoryId,
      agentId: scope.agentId,
    });
  }
  return fail();
}

interface CapturedMember {
  readonly modelId: string;
  readonly modelVersion: number;
  readonly modelIdentity: string;
  readonly providerFingerprint: string;
  readonly memberIndex: number;
}

interface CapturedMapping {
  readonly id: string;
  readonly version: number;
  readonly tier: string;
  readonly poolId: string;
  readonly poolVersion: number;
  readonly sourceScope: TierMappingScope;
  readonly membersByRef: ReadonlyMap<string, CapturedMember>;
}

interface CapturedGroup {
  readonly agentId: string;
  readonly mappings: readonly CapturedMapping[];
  readonly mappingsByTier: ReadonlyMap<string, CapturedMapping>;
}

interface CapturedSnapshot {
  readonly tenant: string;
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly groups: readonly CapturedGroup[];
  readonly groupsByAgent: ReadonlyMap<string, CapturedGroup>;
}

const modelRefKey = (modelId: string, modelVersion: number): string =>
  JSON.stringify([modelId, modelVersion]);

function captureSnapshot(snapshot: TierScopeReadbackSnapshot): CapturedSnapshot {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !validText(snapshot.tenant) ||
    !validText(snapshot.organizationId) ||
    !validText(snapshot.repositoryId) ||
    !Array.isArray(snapshot.groups) ||
    snapshot.groups.length < 1 ||
    snapshot.groups.length > MAX_GROUPS
  )
    fail();

  const { tenant, organizationId, repositoryId } = snapshot;
  const groupsByAgent = new Map<string, CapturedGroup>();
  const groups: CapturedGroup[] = [];

  for (const rawGroup of snapshot.groups as readonly TierScopeReadbackGroup[]) {
    if (
      !rawGroup ||
      typeof rawGroup !== 'object' ||
      !validText(rawGroup.agentId) ||
      groupsByAgent.has(rawGroup.agentId) ||
      !Array.isArray(rawGroup.mappings) ||
      rawGroup.mappings.length < 1 ||
      rawGroup.mappings.length > MAX_MAPPINGS_PER_GROUP
    )
      fail();

    const agentId = rawGroup.agentId;
    const mappingsByTier = new Map<string, CapturedMapping>();
    const mappings: CapturedMapping[] = [];

    for (const rawMapping of rawGroup.mappings as readonly TierScopeReadbackMapping[]) {
      if (
        !rawMapping ||
        typeof rawMapping !== 'object' ||
        !validText(rawMapping.id) ||
        !validVersion(rawMapping.version) ||
        !validText(rawMapping.tier) ||
        mappingsByTier.has(rawMapping.tier) ||
        !validText(rawMapping.poolId) ||
        !validVersion(rawMapping.poolVersion) ||
        !Array.isArray(rawMapping.members) ||
        rawMapping.members.length < 1 ||
        rawMapping.members.length > MAX_MEMBERS_PER_MAPPING
      )
        fail();

      const sourceScope = copyScope(rawMapping.sourceScope, organizationId, repositoryId, agentId);
      const membersByRef = new Map<string, CapturedMember>();

      for (let memberIndex = 0; memberIndex < rawMapping.members.length; memberIndex += 1) {
        const rawMember = rawMapping.members[memberIndex];
        if (
          !rawMember ||
          typeof rawMember !== 'object' ||
          !validText(rawMember.modelId, 200) ||
          !validVersion(rawMember.modelVersion) ||
          !validText(rawMember.modelIdentity) ||
          !validFingerprint(rawMember.providerFingerprint)
        )
          fail();
        const key = modelRefKey(rawMember.modelId, rawMember.modelVersion);
        if (membersByRef.has(key)) fail();
        membersByRef.set(key, {
          modelId: rawMember.modelId,
          modelVersion: rawMember.modelVersion,
          modelIdentity: rawMember.modelIdentity,
          providerFingerprint: rawMember.providerFingerprint,
          memberIndex,
        });
      }

      const capturedMapping: CapturedMapping = {
        id: rawMapping.id,
        version: rawMapping.version,
        tier: rawMapping.tier,
        poolId: rawMapping.poolId,
        poolVersion: rawMapping.poolVersion,
        sourceScope,
        membersByRef,
      };
      mappingsByTier.set(capturedMapping.tier, capturedMapping);
      mappings.push(capturedMapping);
    }

    const capturedGroup: CapturedGroup = { agentId, mappings, mappingsByTier };
    groupsByAgent.set(agentId, capturedGroup);
    groups.push(capturedGroup);
  }

  return { tenant, organizationId, repositoryId, groups, groupsByAgent };
}

/**
 * Checks offline that every recorded vote selection names a selectable member
 * of its validated agent mapping in the immutable TierScopeReadbackSnapshot.
 *
 * Internal read-only helper: does not resolve inheritance, activate providers,
 * alter consensus, or persist grants.
 */
export function auditTierFallbackVotes(
  snapshot: TierScopeReadbackSnapshot,
  input: TierFallbackVoteAuditInput,
): TierFallbackVoteAudit {
  const capturedSnapshot = captureSnapshot(snapshot);
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.selections) ||
    input.selections.length < 1 ||
    input.selections.length > MAX_SELECTIONS ||
    !Array.isArray(input.vendorPairs) ||
    input.vendorPairs.length > MAX_VENDOR_PAIRS
  )
    fail();

  const vendorPairs: IndependentVendorPair[] = [];
  for (const rawPair of input.vendorPairs) {
    if (!rawPair || typeof rawPair !== 'object') fail();
    const { first, second } = rawPair;
    if (!validText(first) || !validText(second) || first === second) fail();
    vendorPairs.push({ first, second });
  }

  const selectionsByAgentAndTier = new Map<string, Map<string, TierFallbackVoteSelection>>();

  for (const rawSelection of input.selections) {
    if (!rawSelection || typeof rawSelection !== 'object') fail();
    const { agentId, tier, mappingId, mappingVersion, poolId, poolVersion, modelId, modelVersion } =
      rawSelection;
    if (
      !validText(agentId) ||
      !validText(tier) ||
      !validText(mappingId) ||
      !validVersion(mappingVersion) ||
      !validText(poolId) ||
      !validVersion(poolVersion) ||
      !validText(modelId, 200) ||
      !validVersion(modelVersion)
    )
      fail();

    const group = capturedSnapshot.groupsByAgent.get(agentId);
    if (!group) fail();
    const mapping = group.mappingsByTier.get(tier);
    if (!mapping) fail();

    let agentSelections = selectionsByAgentAndTier.get(agentId);
    if (!agentSelections) {
      agentSelections = new Map<string, TierFallbackVoteSelection>();
      selectionsByAgentAndTier.set(agentId, agentSelections);
    }
    if (agentSelections.has(tier)) fail();

    if (
      mapping.id !== mappingId ||
      mapping.version !== mappingVersion ||
      mapping.poolId !== poolId ||
      mapping.poolVersion !== poolVersion
    )
      fail();

    agentSelections.set(tier, {
      agentId,
      tier,
      mappingId,
      mappingVersion,
      poolId,
      poolVersion,
      modelId,
      modelVersion,
    });
  }

  const auditedGroups: AuditedTierFallbackVoteGroup[] = [];

  for (const group of capturedSnapshot.groups) {
    const agentSelections = selectionsByAgentAndTier.get(group.agentId);
    if (!agentSelections || agentSelections.size !== group.mappings.length) fail();

    const votes: AuditedTierFallbackVote[] = [];
    const independentVotes: IndependentVoteSelection[] = [];

    for (const mapping of group.mappings) {
      const selection = agentSelections.get(mapping.tier);
      if (!selection) fail();

      const member = mapping.membersByRef.get(
        modelRefKey(selection.modelId, selection.modelVersion),
      );
      if (!member) fail();

      const position: TierFallbackVotePosition = member.memberIndex === 0 ? 'primary' : 'fallback';
      const fallbackIndex = member.memberIndex === 0 ? null : member.memberIndex - 1;

      independentVotes.push({
        tier: mapping.tier,
        modelIdentity: member.modelIdentity,
        providerFingerprint: member.providerFingerprint,
      });

      votes.push(
        Object.freeze({
          agentId: group.agentId,
          tier: mapping.tier,
          mappingId: mapping.id,
          mappingVersion: mapping.version,
          poolId: mapping.poolId,
          poolVersion: mapping.poolVersion,
          sourceScope: mapping.sourceScope,
          modelId: member.modelId,
          modelVersion: member.modelVersion,
          modelIdentity: member.modelIdentity,
          position,
          memberIndex: member.memberIndex,
          fallbackIndex,
        }),
      );
    }

    const applicablePairs = vendorPairs.filter(
      (pair) => group.mappingsByTier.has(pair.first) && group.mappingsByTier.has(pair.second),
    );
    validateIndependentVotes(independentVotes, applicablePairs);

    auditedGroups.push(
      Object.freeze({
        agentId: group.agentId,
        votes: Object.freeze(votes),
      }),
    );
  }

  return Object.freeze({
    tenant: capturedSnapshot.tenant,
    organizationId: capturedSnapshot.organizationId,
    repositoryId: capturedSnapshot.repositoryId,
    groups: Object.freeze(auditedGroups),
  });
}
