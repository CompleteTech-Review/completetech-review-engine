import { validateIndependentPools, type IndependentVendorPair } from './independence.js';

export interface TierMappingReference {
  readonly id: string;
  readonly version: number;
  readonly tier: string;
  readonly poolId: string;
  readonly poolVersion: number;
}

export interface TierReadbackStoreMember {
  readonly modelId: string;
  readonly modelVersion: number;
}

export interface TierReadbackStoreMapping {
  readonly id: string;
  readonly version: number;
  readonly tierKey: string;
  readonly poolId: string;
  readonly poolVersion: number;
  readonly members: readonly TierReadbackStoreMember[];
}

export interface TierMappingReadStore {
  getTierMapping(
    tenant: string,
    reference: { readonly id: string; readonly version: number },
  ): Promise<TierReadbackStoreMapping | null>;
}

export interface TrustedTierModel {
  readonly modelIdentity: string;
  readonly providerFingerprint: string;
}

export interface TierReadbackInput {
  readonly tenant: string;
  readonly mappings: readonly TierMappingReference[];
  /** Keys are produced with tierInventoryKey(modelId, modelVersion). */
  readonly inventory: ReadonlyMap<string, TrustedTierModel>;
  readonly vendorPairs: readonly IndependentVendorPair[];
}

export interface TierReadbackMember extends TrustedTierModel, TierReadbackStoreMember {}

export interface TierReadbackTier {
  readonly tier: string;
  readonly mappingId: string;
  readonly mappingVersion: number;
  readonly poolId: string;
  readonly poolVersion: number;
  readonly members: readonly TierReadbackMember[];
}

export interface TierReadbackSnapshot {
  readonly tenant: string;
  readonly tiers: readonly TierReadbackTier[];
}

/** Stable, unambiguous key for one exact model ID and version. */
export function tierInventoryKey(modelId: string, modelVersion: number): string {
  return JSON.stringify([modelId, modelVersion]);
}

const validText = (value: unknown, max = 256): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;
const validVersion = (value: unknown): value is number =>
  Number.isInteger(value) && typeof value === 'number' && value > 0 && value <= 2_147_483_647;
const fail = (): never => {
  throw new TypeError('Invalid tier mapping readback');
};

/** Resolves explicitly pinned mappings against trusted inventory without choosing or activating models. */
export async function validateTierReadback(
  input: TierReadbackInput,
  store: TierMappingReadStore,
): Promise<TierReadbackSnapshot> {
  if (
    !input ||
    !validText(input.tenant) ||
    !Array.isArray(input.mappings) ||
    input.mappings.length < 1 ||
    input.mappings.length > 128 ||
    !(input.inventory instanceof Map) ||
    !Array.isArray(input.vendorPairs) ||
    input.vendorPairs.length > 128 ||
    !store ||
    typeof store.getTierMapping !== 'function'
  )
    fail();

  const tenant = input.tenant;
  const getTierMapping = store.getTierMapping;
  const mappings: TierMappingReference[] = [];
  const seenTiers = new Set<string>();
  const seenRefs = new Set<string>();
  for (const reference of input.mappings) {
    if (!reference) fail();
    const { id, version, tier, poolId, poolVersion } = reference;
    if (
      !validText(id) ||
      !validVersion(version) ||
      !validText(tier) ||
      !validText(poolId) ||
      !validVersion(poolVersion) ||
      seenTiers.has(tier)
    )
      fail();
    const refKey = JSON.stringify([id, version]);
    if (seenRefs.has(refKey)) fail();
    seenRefs.add(refKey);
    seenTiers.add(tier);
    mappings.push({ id, version, tier, poolId, poolVersion });
  }

  const inventory = new Map<string, TrustedTierModel>();
  for (const [key, entry] of input.inventory) {
    if (entry && typeof entry === 'object') {
      const { modelIdentity, providerFingerprint } = entry;
      inventory.set(key, { modelIdentity, providerFingerprint });
    } else {
      inventory.set(key, entry);
    }
  }

  const vendorPairs: IndependentVendorPair[] = [];
  for (const pair of input.vendorPairs) {
    if (pair && typeof pair === 'object') {
      const { first, second } = pair;
      vendorPairs.push({ first, second });
    } else {
      vendorPairs.push(pair);
    }
  }

  const tiers: TierReadbackTier[] = [];
  for (const reference of mappings) {
    const stored = await getTierMapping.call(store, tenant, {
      id: reference.id,
      version: reference.version,
    });
    if (stored === null) throw new TypeError('Invalid tier mapping readback');
    const storedMembers = stored.members;
    const memberCount = Array.isArray(storedMembers) ? storedMembers.length : 0;
    if (
      stored.id !== reference.id ||
      stored.version !== reference.version ||
      stored.tierKey !== reference.tier ||
      stored.poolId !== reference.poolId ||
      stored.poolVersion !== reference.poolVersion ||
      !Array.isArray(storedMembers) ||
      memberCount < 1 ||
      memberCount > 128
    )
      fail();

    const seenMembers = new Set<string>();
    const members: TierReadbackMember[] = [];
    for (let index = 0; index < memberCount; index += 1) {
      const member = storedMembers[index];
      if (!member) fail();
      const modelId = member.modelId;
      const modelVersion = member.modelVersion;
      if (!validText(modelId, 200) || !validVersion(modelVersion)) fail();
      const exactKey = tierInventoryKey(modelId, modelVersion);
      if (seenMembers.has(exactKey)) fail();
      seenMembers.add(exactKey);
      const trusted = inventory.get(exactKey);
      if (trusted === undefined) throw new TypeError('Invalid tier mapping readback');
      if (
        !validText(trusted.modelIdentity) ||
        !validText(trusted.providerFingerprint, 71) ||
        !/^sha256:[a-f0-9]{64}$/.test(trusted.providerFingerprint)
      )
        fail();
      members.push({
        modelId,
        modelVersion,
        modelIdentity: trusted.modelIdentity,
        providerFingerprint: trusted.providerFingerprint,
      });
    }
    tiers.push({
      tier: reference.tier,
      mappingId: reference.id,
      mappingVersion: reference.version,
      poolId: reference.poolId,
      poolVersion: reference.poolVersion,
      members,
    });
  }

  validateIndependentPools(
    tiers.map((tier) => ({
      tier: tier.tier,
      members: tier.members.map(({ modelIdentity, providerFingerprint }) => ({
        modelIdentity,
        providerFingerprint,
      })),
    })),
    vendorPairs,
  );
  return Object.freeze({
    tenant,
    tiers: Object.freeze(
      tiers.map((tier) =>
        Object.freeze({
          ...tier,
          members: Object.freeze(tier.members.map((member) => Object.freeze(member))),
        }),
      ),
    ),
  });
}
