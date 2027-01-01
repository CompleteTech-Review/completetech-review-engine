import { validateIndependentPools, type IndependentVendorPair } from './independence.js';

export type TierMappingScope =
  | { readonly kind: 'organization'; readonly organizationId: string }
  | { readonly kind: 'repository'; readonly organizationId: string; readonly repositoryId: string }
  | {
      readonly kind: 'agent';
      readonly organizationId: string;
      readonly repositoryId: string;
      readonly agentId: string;
    };

export interface ScopedTierMappingReference {
  readonly id: string;
  readonly version: number;
  readonly tier: string;
  readonly poolId: string;
  readonly poolVersion: number;
  /** Explicit owner from which this already-resolved pin is inherited or assigned. */
  readonly sourceScope: TierMappingScope;
}

export interface TierScopeInventoryEntry {
  readonly tenant: string;
  readonly scope: TierMappingScope;
}

export interface TierScopeReadbackMember {
  readonly modelId: string;
  readonly modelVersion: number;
}

export interface TierReadbackStoreMapping {
  readonly id: string;
  readonly version: number;
  readonly tierKey: string;
  readonly poolId: string;
  readonly poolVersion: number;
  readonly members: readonly TierScopeReadbackMember[];
}

export interface TierScopeMappingStore {
  getTierMapping(
    tenant: string,
    reference: { readonly id: string; readonly version: number },
  ): Promise<TierReadbackStoreMapping | null>;
}

export interface TierScopeTrustedModel {
  readonly modelIdentity: string;
  readonly providerFingerprint: string;
}

export interface TierScopeReadbackInput {
  readonly tenant: string;
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly groups: readonly {
    readonly agentId: string;
    readonly mappings: readonly ScopedTierMappingReference[];
  }[];
  /** Exact mapping revision ownership, keyed by tierScopeInventoryKey. */
  readonly ownership: ReadonlyMap<string, TierScopeInventoryEntry>;
  /** Exact model revision identity data, keyed by tierScopeModelInventoryKey. */
  readonly inventory: ReadonlyMap<string, TierScopeTrustedModel>;
  readonly vendorPairs: readonly IndependentVendorPair[];
}

export interface TierScopeReadbackMapping extends ScopedTierMappingReference {
  readonly members: readonly (TierScopeReadbackMember & TierScopeTrustedModel)[];
}

export interface TierScopeReadbackGroup {
  readonly agentId: string;
  readonly mappings: readonly TierScopeReadbackMapping[];
}

export interface TierScopeReadbackSnapshot {
  readonly tenant: string;
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly groups: readonly TierScopeReadbackGroup[];
}

const validText = (value: unknown, max = 256): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;
const validVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2_147_483_647;
const fail = (): never => {
  throw new TypeError('Invalid tier mapping readback');
};

export function tierScopeInventoryKey(tenant: string, id: string, version: number): string {
  return JSON.stringify([tenant, id, version]);
}

export function tierScopeModelInventoryKey(modelId: string, modelVersion: number): string {
  return JSON.stringify([modelId, modelVersion]);
}

function scopeKey(scope: TierMappingScope): string {
  if (!scope || typeof scope !== 'object') fail();
  if (scope.kind === 'organization' && validText(scope.organizationId))
    return JSON.stringify(['organization', scope.organizationId]);
  if (
    scope.kind === 'repository' &&
    validText(scope.organizationId) &&
    validText(scope.repositoryId)
  )
    return JSON.stringify(['repository', scope.organizationId, scope.repositoryId]);
  if (
    scope.kind === 'agent' &&
    validText(scope.organizationId) &&
    validText(scope.repositoryId) &&
    validText(scope.agentId)
  )
    return JSON.stringify(['agent', scope.organizationId, scope.repositoryId, scope.agentId]);
  return fail();
}

function copyScope(scope: TierMappingScope): TierMappingScope {
  const key = scopeKey(scope);
  void key;
  if (scope.kind === 'organization')
    return { kind: 'organization', organizationId: scope.organizationId };
  if (scope.kind === 'repository')
    return {
      kind: 'repository',
      organizationId: scope.organizationId,
      repositoryId: scope.repositoryId,
    };
  return {
    kind: 'agent',
    organizationId: scope.organizationId,
    repositoryId: scope.repositoryId,
    agentId: scope.agentId,
  };
}

/** Reads explicitly resolved mapping pins only after validating tenant and scope ownership. */
export async function validateTierReadback(
  input: TierScopeReadbackInput,
  store: TierScopeMappingStore,
): Promise<TierScopeReadbackSnapshot> {
  if (
    !input ||
    !validText(input.tenant) ||
    !validText(input.organizationId) ||
    !validText(input.repositoryId) ||
    !Array.isArray(input.groups) ||
    input.groups.length < 1 ||
    input.groups.length > 128 ||
    !(input.ownership instanceof Map) ||
    !(input.inventory instanceof Map) ||
    !Array.isArray(input.vendorPairs) ||
    input.vendorPairs.length > 128 ||
    !store ||
    typeof store.getTierMapping !== 'function'
  )
    fail();

  const tenant = input.tenant;
  const organizationId = input.organizationId;
  const repositoryId = input.repositoryId;
  const getTierMapping = store.getTierMapping;

  const seenPins = new Map<
    string,
    { tier: string; poolId: string; poolVersion: number; sourceKey: string }
  >();
  const groups = input.groups.map((group) => {
    if (
      !group ||
      !validText(group.agentId) ||
      !Array.isArray(group.mappings) ||
      group.mappings.length < 1 ||
      group.mappings.length > 128
    )
      fail();
    const seenTiers = new Set<string>();
    const mappings = group.mappings.map((pin) => {
      if (!pin) fail();
      const { id, version, tier, poolId, poolVersion, sourceScope } = pin;
      if (
        !validText(id) ||
        !validVersion(version) ||
        !validText(tier) ||
        !validText(poolId) ||
        !validVersion(poolVersion) ||
        seenTiers.has(tier)
      )
        fail();
      seenTiers.add(tier);
      const ownerKey = tierScopeInventoryKey(tenant, id, version);
      const ownership = input.ownership.get(ownerKey);
      const sourceKey = scopeKey(sourceScope);
      if (!ownership || ownership.tenant !== tenant || scopeKey(ownership.scope) !== sourceKey)
        fail();
      const allowed =
        sourceScope.kind === 'organization'
          ? sourceScope.organizationId === organizationId
          : sourceScope.organizationId === organizationId &&
            sourceScope.repositoryId === repositoryId &&
            (sourceScope.kind === 'repository' || sourceScope.agentId === group.agentId);
      if (!allowed) fail();
      const seenPin = seenPins.get(ownerKey);
      if (seenPin) {
        if (
          seenPin.tier !== tier ||
          seenPin.poolId !== poolId ||
          seenPin.poolVersion !== poolVersion ||
          seenPin.sourceKey !== sourceKey
        )
          fail();
      } else {
        seenPins.set(ownerKey, { tier, poolId, poolVersion, sourceKey });
      }
      const pinnedScope = copyScope(sourceScope);
      return { id, version, tier, poolId, poolVersion, sourceScope: pinnedScope };
    });
    return { agentId: group.agentId, mappings };
  });

  const agentIds = new Set<string>();
  for (const group of groups) {
    if (agentIds.has(group.agentId)) fail();
    agentIds.add(group.agentId);
  }
  const inventory = new Map<string, TierScopeTrustedModel>();
  for (const [key, value] of input.inventory) {
    if (!value || typeof value !== 'object') fail();
    const { modelIdentity, providerFingerprint } = value;
    if (
      !validText(modelIdentity) ||
      !validText(providerFingerprint, 71) ||
      !/^sha256:[a-f0-9]{64}$/.test(providerFingerprint)
    )
      fail();
    inventory.set(key, { modelIdentity, providerFingerprint });
  }
  const vendorPairs = input.vendorPairs.map((pair) => {
    if (!pair) fail();
    return { first: pair.first, second: pair.second };
  });

  // Every pin has passed scope ownership before the first read.
  const validatedRevisions = new Map<
    string,
    readonly (TierScopeReadbackMember & TierScopeTrustedModel)[]
  >();
  const resolvedGroups: TierScopeReadbackGroup[] = [];
  for (const group of groups) {
    const resolved: TierScopeReadbackMapping[] = [];
    for (const pin of group.mappings) {
      const revisionKey = tierScopeInventoryKey(tenant, pin.id, pin.version);
      let members = validatedRevisions.get(revisionKey);
      if (members === undefined) {
        const stored = await getTierMapping.call(store, tenant, {
          id: pin.id,
          version: pin.version,
        });
        if (stored === null) throw new TypeError('Invalid tier mapping readback');
        if (
          stored.id !== pin.id ||
          stored.version !== pin.version ||
          stored.tierKey !== pin.tier ||
          stored.poolId !== pin.poolId ||
          stored.poolVersion !== pin.poolVersion ||
          !Array.isArray(stored.members) ||
          stored.members.length < 1 ||
          stored.members.length > 128
        )
          fail();
        const seenMembers = new Set<string>();
        members = Object.freeze(
          stored.members.map((member) => {
            if (!member || !validText(member.modelId, 200) || !validVersion(member.modelVersion))
              fail();
            const key = tierScopeModelInventoryKey(member.modelId, member.modelVersion);
            if (seenMembers.has(key)) fail();
            seenMembers.add(key);
            const trusted = inventory.get(key);
            if (trusted === undefined) throw new TypeError('Invalid tier mapping readback');
            return Object.freeze({
              modelId: member.modelId,
              modelVersion: member.modelVersion,
              ...trusted,
            });
          }),
        );
        validatedRevisions.set(revisionKey, members);
      }
      resolved.push({ ...pin, members });
    }
    validateIndependentPools(
      resolved.map((mapping) => ({
        tier: mapping.tier,
        members: mapping.members.map(({ modelIdentity, providerFingerprint }) => ({
          modelIdentity,
          providerFingerprint,
        })),
      })),
      vendorPairs,
    );
    resolvedGroups.push({ agentId: group.agentId, mappings: resolved });
  }
  return Object.freeze({
    tenant,
    organizationId,
    repositoryId,
    groups: Object.freeze(
      resolvedGroups.map((group) =>
        Object.freeze({
          agentId: group.agentId,
          mappings: Object.freeze(
            group.mappings.map((mapping) =>
              Object.freeze({
                ...mapping,
                sourceScope: Object.freeze(mapping.sourceScope),
                members: Object.freeze(mapping.members.map((member) => Object.freeze(member))),
              }),
            ),
          ),
        }),
      ),
    ),
  });
}
