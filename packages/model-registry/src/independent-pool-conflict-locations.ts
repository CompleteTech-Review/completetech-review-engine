import {
  validateIndependentPools,
  type IndependentTierPool,
  type IndependentVendorPair,
} from './independence.js';

const MAX_EXAMPLES = 20;

export interface IndependentPoolConflictLocationInput {
  readonly pools: readonly IndependentTierPool[];
  readonly vendorPairs: readonly IndependentVendorPair[];
}

export type IndependentPoolConflictLocation =
  | Readonly<{
      code: 'shared-model';
      first: Readonly<{ tierIndex: number; memberIndex: number }>;
      second: Readonly<{ tierIndex: number; memberIndex: number }>;
    }>
  | Readonly<{
      code: 'shared-provider';
      vendorPairIndex: number;
      first: Readonly<{ tierIndex: number; memberIndex: number }>;
      second: Readonly<{ tierIndex: number; memberIndex: number }>;
    }>;

export interface IndependentPoolConflictLocations {
  readonly valid: boolean;
  readonly conflicts: readonly IndependentPoolConflictLocation[];
  readonly omitted: number;
  readonly validationError?: 'validation-failed';
}

/** Reports bounded positional diagnostics for a copied independent pool inventory. */
export function diagnoseIndependentPoolConflictLocations(
  input: IndependentPoolConflictLocationInput,
): IndependentPoolConflictLocations {
  let pools: IndependentTierPool[];
  let vendorPairs: IndependentVendorPair[];
  try {
    pools = input.pools.map((pool) => ({
      tier: pool.tier,
      members: pool.members.map((member) => ({
        modelIdentity: member.modelIdentity,
        providerFingerprint: member.providerFingerprint,
      })),
    }));
    vendorPairs = input.vendorPairs.map((pair) => ({ first: pair.first, second: pair.second }));
  } catch {
    return { valid: false, conflicts: [], omitted: 0, validationError: 'validation-failed' };
  }

  try {
    validateIndependentPools(pools, vendorPairs);
    return { valid: true, conflicts: [], omitted: 0 };
  } catch {
    // The validator is authoritative; the positional scan below only explains its rejection.
  }

  const found: IndependentPoolConflictLocation[] = [];
  let omitted = 0;
  const add = (conflict: IndependentPoolConflictLocation): void => {
    if (found.length < MAX_EXAMPLES) found.push(conflict);
    else omitted += 1;
  };
  const neutralized = pools.map((pool) => ({
    tier: pool.tier,
    members: pool.members.map((member) => ({ ...member })),
  }));
  let replacement = 0;
  const modelIdentities = new Set(
    pools.flatMap((pool) => pool.members.map((member) => member.modelIdentity)),
  );
  const providerFingerprints = new Set(
    pools.flatMap((pool) => pool.members.map((member) => member.providerFingerprint)),
  );
  const uniqueModelIdentity = (): string => {
    let candidate: string;
    do candidate = `diagnostic-model-${++replacement}`;
    while (modelIdentities.has(candidate));
    modelIdentities.add(candidate);
    return candidate;
  };
  const uniqueFingerprint = (): string => {
    let candidate: string;
    do candidate = `sha256:${(++replacement).toString(16).padStart(64, '0')}`;
    while (providerFingerprints.has(candidate));
    providerFingerprints.add(candidate);
    return candidate;
  };

  const firstModel = new Map<string, Readonly<{ tierIndex: number; memberIndex: number }>>();
  for (let tierIndex = 0; tierIndex < pools.length; tierIndex += 1) {
    const pool = pools[tierIndex]!;
    for (let memberIndex = 0; memberIndex < pool.members.length; memberIndex += 1) {
      const member = pool.members[memberIndex]!;
      const previous = firstModel.get(member.modelIdentity);
      if (previous && previous.tierIndex !== tierIndex) {
        add({
          code: 'shared-model',
          first: previous,
          second: { tierIndex, memberIndex },
        });
        neutralized[tierIndex]!.members[memberIndex]!.modelIdentity = uniqueModelIdentity();
      } else {
        firstModel.set(member.modelIdentity, { tierIndex, memberIndex });
      }
    }
  }

  for (let vendorPairIndex = 0; vendorPairIndex < vendorPairs.length; vendorPairIndex += 1) {
    const pair = vendorPairs[vendorPairIndex]!;
    const firstTier = pools.findIndex((pool) => pool.tier === pair.first);
    const secondTier = pools.findIndex((pool) => pool.tier === pair.second);
    if (firstTier < 0 || secondTier < 0) continue;
    const firstByProvider = new Map<string, number>();
    pools[firstTier]!.members.forEach((member, memberIndex) => {
      if (!firstByProvider.has(member.providerFingerprint))
        firstByProvider.set(member.providerFingerprint, memberIndex);
    });
    pools[secondTier]!.members.forEach((member, memberIndex) => {
      const firstMemberIndex = firstByProvider.get(member.providerFingerprint);
      if (firstMemberIndex === undefined) return;
      add({
        code: 'shared-provider',
        vendorPairIndex,
        first: { tierIndex: firstTier, memberIndex: firstMemberIndex },
        second: { tierIndex: secondTier, memberIndex },
      });
      neutralized[secondTier]!.members[memberIndex]!.providerFingerprint = uniqueFingerprint();
    });
  }

  try {
    validateIndependentPools(neutralized, vendorPairs);
  } catch {
    return { valid: false, conflicts: [], omitted: 0, validationError: 'validation-failed' };
  }
  return { valid: false, conflicts: found, omitted };
}
