import type { TierReadbackSnapshot, TierReadbackTier } from './tier-readback.js';

export interface TierReadbackAuditDiffInput {
  /** The caller attests that both validated snapshots use the same mapping scope. */
  readonly sameMappingScope: boolean;
}

export interface TierReadbackAuditMember {
  readonly modelId: string;
  readonly modelVersion: number;
  readonly modelIdentity: string;
}

export interface TierReadbackAuditTierDiff {
  readonly tier: string;
  readonly oldMapping: { readonly id: string; readonly version: number };
  readonly newMapping: { readonly id: string; readonly version: number };
  readonly oldPool: { readonly id: string; readonly version: number };
  readonly newPool: { readonly id: string; readonly version: number };
  readonly membership: 'unchanged' | 'changed';
  readonly primary: {
    readonly changed: boolean;
    readonly old: TierReadbackAuditMember | null;
    readonly new: TierReadbackAuditMember | null;
  };
  readonly fallbacks: {
    readonly added: readonly TierReadbackAuditMember[];
    readonly removed: readonly TierReadbackAuditMember[];
    readonly orderChanged: boolean;
  };
  readonly revisionOnly: boolean;
}

export interface TierReadbackAuditDiff {
  readonly tenant: string;
  readonly tiers: readonly TierReadbackAuditTierDiff[];
}

const validText = (value: unknown, max = 256): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;
const validVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
const invalid = (): never => {
  throw new TypeError('Invalid tier readback audit diff');
};

export function validateTierReadbackAuditSnapshot(value: TierReadbackSnapshot): void {
  if (
    !value ||
    !validText(value.tenant) ||
    !Array.isArray(value.tiers) ||
    value.tiers.length < 1 ||
    value.tiers.length > 128
  )
    invalid();
  const tiers = new Set<string>();
  for (const item of value.tiers) {
    if (
      !item ||
      !validText(item.tier) ||
      tiers.has(item.tier) ||
      !validText(item.mappingId) ||
      !validVersion(item.mappingVersion) ||
      !validText(item.poolId) ||
      !validVersion(item.poolVersion) ||
      !Array.isArray(item.members) ||
      item.members.length < 1 ||
      item.members.length > 128
    )
      invalid();
    tiers.add(item.tier);
    const refs = new Set<string>();
    for (const member of item.members) {
      if (
        !member ||
        !validText(member.modelId, 200) ||
        !validVersion(member.modelVersion) ||
        !validText(member.modelIdentity) ||
        !validText(member.providerFingerprint, 71) ||
        !/^sha256:[a-f0-9]{64}$/.test(member.providerFingerprint)
      )
        invalid();
      const key = JSON.stringify([member.modelId, member.modelVersion]);
      if (refs.has(key)) invalid();
      refs.add(key);
    }
  }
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
const auditMember = (
  member: TierReadbackTier['members'][number] | undefined,
): TierReadbackAuditMember | null =>
  member
    ? {
        modelId: member.modelId,
        modelVersion: member.modelVersion,
        modelIdentity: member.modelIdentity,
      }
    : null;
const refKey = (member: TierReadbackTier['members'][number]) =>
  JSON.stringify([member.modelId, member.modelVersion]);

export function assertTierReadbackAuditPinConsistency(
  snapshots: readonly TierReadbackSnapshot[],
): void {
  const mappingRevisions = new Map<string, TierReadbackTier>();
  const poolRevisions = new Map<string, TierReadbackTier>();
  for (const snapshot of snapshots) {
    for (const tier of snapshot.tiers) {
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

/** Builds a bounded metadata projection from two independently validated snapshots. */
export function projectTierReadbackAuditDiff(
  before: TierReadbackSnapshot,
  after: TierReadbackSnapshot,
  input: TierReadbackAuditDiffInput,
): TierReadbackAuditDiff {
  validateTierReadbackAuditSnapshot(before);
  validateTierReadbackAuditSnapshot(after);
  if (input?.sameMappingScope !== true || before.tenant !== after.tenant) invalid();

  const oldByTier = new Map(before.tiers.map((tier) => [tier.tier, tier]));
  const newByTier = new Map(after.tiers.map((tier) => [tier.tier, tier]));
  if (
    oldByTier.size !== newByTier.size ||
    [...oldByTier.keys()].some((tier) => !newByTier.has(tier))
  )
    invalid();

  assertTierReadbackAuditPinConsistency([before, after]);

  const result = [...oldByTier.keys()].sort().map((tierName): TierReadbackAuditTierDiff => {
    const oldTier = oldByTier.get(tierName)!;
    const newTier = newByTier.get(tierName)!;
    const oldPrimary = oldTier.members[0];
    const newPrimary = newTier.members[0];
    const oldFallbacks = oldTier.members.slice(1);
    const newFallbacks = newTier.members.slice(1);
    const oldFallbackSet = new Set(oldFallbacks.map(refKey));
    const newFallbackSet = new Set(newFallbacks.map(refKey));
    const added = newFallbacks
      .filter((member) => !oldFallbackSet.has(refKey(member)))
      .map((member) => auditMember(member)!);
    const removed = oldFallbacks
      .filter((member) => !newFallbackSet.has(refKey(member)))
      .map((member) => auditMember(member)!);
    const oldFallbackCommon = oldFallbacks
      .filter((member) => newFallbackSet.has(refKey(member)))
      .map(refKey);
    const newFallbackCommon = newFallbacks
      .filter((member) => oldFallbackSet.has(refKey(member)))
      .map(refKey);
    const oldContents = oldTier.members.map(memberKey);
    const newContents = newTier.members.map(memberKey);
    const newContentSet = new Set(newContents);
    const membershipChanged =
      oldContents.length !== newContents.length ||
      oldContents.some((key) => !newContentSet.has(key));
    const pinsChanged =
      oldTier.mappingId !== newTier.mappingId ||
      oldTier.mappingVersion !== newTier.mappingVersion ||
      oldTier.poolId !== newTier.poolId ||
      oldTier.poolVersion !== newTier.poolVersion;
    return {
      tier: tierName,
      oldMapping: { id: oldTier.mappingId, version: oldTier.mappingVersion },
      newMapping: { id: newTier.mappingId, version: newTier.mappingVersion },
      oldPool: { id: oldTier.poolId, version: oldTier.poolVersion },
      newPool: { id: newTier.poolId, version: newTier.poolVersion },
      membership: membershipChanged ? 'changed' : 'unchanged',
      primary: {
        changed:
          oldPrimary === undefined ||
          newPrimary === undefined ||
          memberKey(oldPrimary) !== memberKey(newPrimary),
        old: auditMember(oldPrimary),
        new: auditMember(newPrimary),
      },
      fallbacks: {
        added,
        removed,
        orderChanged:
          oldFallbackCommon.length === newFallbackCommon.length &&
          oldFallbackCommon.some((key, index) => key !== newFallbackCommon[index]),
      },
      revisionOnly:
        pinsChanged &&
        oldContents.length === newContents.length &&
        oldContents.every((key, index) => key === newContents[index]),
    };
  });
  return Object.freeze({
    tenant: before.tenant,
    tiers: Object.freeze(result.map((tier) => Object.freeze(tier))),
  });
}
