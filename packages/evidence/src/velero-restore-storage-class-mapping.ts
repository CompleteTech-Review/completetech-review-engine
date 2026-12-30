/** Offline comparison of Velero restore storage class mappings and target inventories. */
export const VELERO_RESTORE_STORAGE_CLASS_MAPPING_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REFERENCE_LIMIT = 10000;

export interface VeleroRestoreClaim {
  readonly targetId: string;
  readonly namespace: string;
  readonly name: string;
  readonly sourceStorageClass:
    { readonly kind: 'explicit'; readonly name: string } | { readonly kind: 'default' | 'unknown' };
}

export interface VeleroRestoreClassMapping {
  readonly targetId: string;
  readonly sourceName: string;
  readonly destinationName: string;
}

export interface VeleroRestoreClassInventory {
  readonly targetId: string;
  readonly complete: boolean;
  readonly classNames: readonly string[];
}

export interface VeleroRestoreStorageSnapshot {
  readonly requiredClaims: readonly VeleroRestoreClaim[];
  readonly mappings: readonly VeleroRestoreClassMapping[];
  readonly targetInventories: readonly VeleroRestoreClassInventory[];
}

export interface VeleroRestoreStorageClassMappingInput {
  readonly baseline: VeleroRestoreStorageSnapshot;
  readonly current: VeleroRestoreStorageSnapshot;
}

export type VeleroRestoreStorageClassStatus =
  'resolved' | 'missing' | 'unresolved' | 'unknown' | 'conflict';
export type VeleroRestoreStorageClassReason =
  | 'destination-not-in-complete-inventory'
  | 'incomplete-target-inventory'
  | 'target-inventory-unavailable'
  | 'unresolved-source-default'
  | 'unknown-source-class'
  | 'mapping-conflict';

export interface VeleroRestoreStorageClassAssessment {
  readonly targetId: string;
  readonly namespace: string;
  readonly claimName: string;
  readonly sourceStorageClassName?: string;
  readonly baselineDestinationStorageClassName?: string;
  readonly destinationStorageClassName?: string;
  readonly baselineStatus: VeleroRestoreStorageClassStatus;
  readonly currentStatus: VeleroRestoreStorageClassStatus;
  readonly regression: boolean;
  readonly reason?: VeleroRestoreStorageClassReason;
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroRestoreStorageClassMappingReport {
  readonly checkerVersion: typeof VELERO_RESTORE_STORAGE_CLASS_MAPPING_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroRestoreStorageClassAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'This compares configuration declarations and supplied inventories only; it does not inspect credentials or establish that a restore ran.',
  'Claim and class inventories, backup selection continuity, and their provenance are caller supplied and are not authenticated here.',
  'Default class resolution requires an explicit source class in normalized claim input; this helper does not infer cluster defaults.',
  'All findings remain model_inferred configuration risk and do not establish restore failure or data loss.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function tuple(...values: string[]): string {
  return JSON.stringify(values);
}

interface ResolvedClaim {
  readonly targetId: string;
  readonly namespace: string;
  readonly name: string;
  readonly sourceStorageClassName?: string;
  readonly sourceKind: 'explicit' | 'default' | 'unknown';
}

interface Resolution {
  readonly status: VeleroRestoreStorageClassStatus;
  readonly destinationStorageClassName?: string;
  readonly reason?: VeleroRestoreStorageClassReason;
}

function normalizeSnapshot(value: unknown): {
  readonly claims: readonly ResolvedClaim[];
  readonly mappings: readonly VeleroRestoreClassMapping[];
  readonly inventories: readonly VeleroRestoreClassInventory[];
} {
  if (!isRecord(value)) fail();
  const { requiredClaims, mappings, targetInventories } = value;
  if (!isDenseArray(requiredClaims) || !isDenseArray(mappings) || !isDenseArray(targetInventories))
    fail();
  if (
    requiredClaims.length > ITEM_LIMIT ||
    mappings.length > ITEM_LIMIT ||
    targetInventories.length > ITEM_LIMIT
  )
    fail();
  let refs = requiredClaims.length + mappings.length + targetInventories.length;
  const claimKeys = new Set<string>();
  const claims: ResolvedClaim[] = requiredClaims.map((raw): ResolvedClaim => {
    if (
      !isRecord(raw) ||
      !isIdentifier(raw.targetId) ||
      !isIdentifier(raw.namespace) ||
      !isIdentifier(raw.name) ||
      !isRecord(raw.sourceStorageClass)
    )
      fail();
    const source = raw.sourceStorageClass;
    const claimKey = tuple(raw.targetId, raw.namespace, raw.name);
    if (claimKeys.has(claimKey)) fail();
    claimKeys.add(claimKey);
    if (source.kind === 'explicit' && isIdentifier(source.name)) {
      return {
        targetId: raw.targetId,
        namespace: raw.namespace,
        name: raw.name,
        sourceStorageClassName: source.name,
        sourceKind: 'explicit',
      };
    }
    if (source.kind === 'default' || source.kind === 'unknown') {
      return {
        targetId: raw.targetId,
        namespace: raw.namespace,
        name: raw.name,
        sourceKind: source.kind,
      };
    }
    return fail();
  });

  const normalizedMappings: VeleroRestoreClassMapping[] = mappings.map((raw) => {
    if (
      !isRecord(raw) ||
      !isIdentifier(raw.targetId) ||
      !isIdentifier(raw.sourceName) ||
      !isIdentifier(raw.destinationName)
    )
      fail();
    return {
      targetId: raw.targetId,
      sourceName: raw.sourceName,
      destinationName: raw.destinationName,
    };
  });
  const inventoryKeys = new Set<string>();
  const inventories: VeleroRestoreClassInventory[] = targetInventories.map((raw) => {
    if (
      !isRecord(raw) ||
      !isIdentifier(raw.targetId) ||
      typeof raw.complete !== 'boolean' ||
      !isDenseArray(raw.classNames) ||
      raw.classNames.length > ITEM_LIMIT
    )
      fail();
    if (inventoryKeys.has(raw.targetId)) fail();
    inventoryKeys.add(raw.targetId);
    const names = new Set<string>();
    for (const name of raw.classNames) {
      if (!isIdentifier(name) || names.has(name)) fail();
      names.add(name);
    }
    refs += raw.classNames.length;
    return { targetId: raw.targetId, complete: raw.complete, classNames: [...names] };
  });
  if (refs > REFERENCE_LIMIT) fail();
  return { claims, mappings: normalizedMappings, inventories };
}

function resolveClaim(
  claim: ResolvedClaim,
  mappings: readonly VeleroRestoreClassMapping[],
  inventories: readonly VeleroRestoreClassInventory[],
): Resolution {
  if (claim.sourceKind === 'default')
    return { status: 'unresolved', reason: 'unresolved-source-default' };
  if (claim.sourceKind === 'unknown' || !claim.sourceStorageClassName)
    return { status: 'unknown', reason: 'unknown-source-class' };
  const candidates = [
    ...new Set(
      mappings
        .filter(
          (mapping) =>
            mapping.targetId === claim.targetId &&
            mapping.sourceName === claim.sourceStorageClassName,
        )
        .map((mapping) => mapping.destinationName),
    ),
  ].sort(compareText);
  if (candidates.length > 1) return { status: 'conflict', reason: 'mapping-conflict' };
  const destination = candidates[0] ?? claim.sourceStorageClassName;
  const inventory = inventories.find((item) => item.targetId === claim.targetId);
  if (!inventory)
    return {
      status: 'unknown',
      destinationStorageClassName: destination,
      reason: 'target-inventory-unavailable',
    };
  if (inventory.classNames.includes(destination))
    return { status: 'resolved', destinationStorageClassName: destination };
  return inventory.complete
    ? {
        status: 'missing',
        destinationStorageClassName: destination,
        reason: 'destination-not-in-complete-inventory',
      }
    : {
        status: 'unknown',
        destinationStorageClassName: destination,
        reason: 'incomplete-target-inventory',
      };
}

/** Compare same-target, same-claim source classes and mapping outcomes across two snapshots. */
export function reviewVeleroRestoreStorageClassMapping(
  input: VeleroRestoreStorageClassMappingInput,
): VeleroRestoreStorageClassMappingReport {
  if (!isRecord(input)) fail();
  const baseline = normalizeSnapshot(input.baseline);
  const current = normalizeSnapshot(input.current);
  const baselineClaims = new Map(
    baseline.claims.map((claim) => [tuple(claim.targetId, claim.namespace, claim.name), claim]),
  );
  const assessments: VeleroRestoreStorageClassAssessment[] = [];
  for (const claim of current.claims) {
    const before = baselineClaims.get(tuple(claim.targetId, claim.namespace, claim.name));
    if (
      !before ||
      before.sourceKind !== claim.sourceKind ||
      before.sourceStorageClassName !== claim.sourceStorageClassName
    )
      continue;
    const prior = resolveClaim(before, baseline.mappings, baseline.inventories);
    const now = resolveClaim(claim, current.mappings, current.inventories);
    assessments.push({
      targetId: claim.targetId,
      namespace: claim.namespace,
      claimName: claim.name,
      ...(claim.sourceStorageClassName
        ? { sourceStorageClassName: claim.sourceStorageClassName }
        : {}),
      ...(prior.destinationStorageClassName
        ? { baselineDestinationStorageClassName: prior.destinationStorageClassName }
        : {}),
      ...(now.destinationStorageClassName
        ? { destinationStorageClassName: now.destinationStorageClassName }
        : {}),
      baselineStatus: prior.status,
      currentStatus: now.status,
      regression: prior.status === 'resolved' && now.status === 'missing',
      ...(now.reason ? { reason: now.reason } : prior.reason ? { reason: prior.reason } : {}),
      evidenceLevel: 'model_inferred',
    });
  }
  assessments.sort(
    (a, b) =>
      compareText(a.targetId, b.targetId) ||
      compareText(a.namespace, b.namespace) ||
      compareText(a.claimName, b.claimName),
  );
  return {
    checkerVersion: VELERO_RESTORE_STORAGE_CLASS_MAPPING_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
    limitations: [...LIMITATIONS],
  };
}
