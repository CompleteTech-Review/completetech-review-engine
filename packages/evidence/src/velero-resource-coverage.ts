/**
 * Offline RecoveryGuard configuration check over caller-normalized Velero backup observations.
 * Declared selection cannot demonstrate backup execution, snapshot integrity, or recoverability.
 */
export const VELERO_RESOURCE_COVERAGE_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export type VeleroSelectionMode = 'all' | 'listed';
export type VeleroBackupState = 'enabled' | 'disabled' | 'unknown';
export type VeleroBackupScope = 'selected-namespaces' | 'uncertain';

export interface VeleroResourceKind {
  readonly group: string;
  readonly resource: string;
}

export interface VeleroResourceSelection {
  readonly mode: VeleroSelectionMode;
  readonly includedResources: readonly VeleroResourceKind[];
  readonly excludedResources: readonly VeleroResourceKind[];
  readonly unresolvedSelectors: boolean;
  readonly scope: VeleroBackupScope;
}

export interface VeleroBackupObservation {
  readonly backupId: string;
  readonly state: VeleroBackupState;
  readonly selection: VeleroResourceSelection;
}

export interface RequiredVeleroResource extends VeleroResourceKind {
  readonly namespace: string;
  readonly name: string;
}

export interface VeleroResourceCoverageInput {
  readonly inventoryComplete: boolean;
  readonly requiredResources: readonly RequiredVeleroResource[];
  readonly backups: readonly VeleroBackupObservation[];
}

export type VeleroResourceCoverageStatus =
  'covered' | 'excluded' | 'disabled-only' | 'absent' | 'unknown';
export type VeleroCoverageUncertaintyReason =
  | 'incomplete-inventory'
  | 'unresolved-selector'
  | 'uncertain-scope'
  | 'unknown-backup-state'
  | 'conflicting-backup-identity';
export type VeleroBackupConflictReason = 'state-mismatch' | 'selection-mismatch';

export interface VeleroBackupRef {
  readonly backupId: string;
}

export interface VeleroBackupIdentityConflict {
  readonly backupId: string;
  readonly reasons: readonly VeleroBackupConflictReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroResourceAssessment extends RequiredVeleroResource {
  readonly status: VeleroResourceCoverageStatus;
  readonly coveringBackups: readonly VeleroBackupRef[];
  readonly excludedBackups: readonly VeleroBackupRef[];
  readonly disabledBackups: readonly VeleroBackupRef[];
  readonly unknownBackups: readonly VeleroBackupRef[];
  readonly conflictingBackups: readonly VeleroBackupRef[];
  readonly uncertaintyReasons: readonly VeleroCoverageUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroResourceCoverageReport {
  readonly checkerVersion: typeof VELERO_RESOURCE_COVERAGE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly resources: readonly VeleroResourceAssessment[];
  readonly conflicts: readonly VeleroBackupIdentityConflict[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Declared Velero resource selection cannot demonstrate backup execution, snapshot integrity, restore success, or RPO compliance.',
  'No Kubernetes API was contacted; caller-normalized observations and required resources must be independently supplied and trusted.',
  'Unresolved selectors and uncertain backup scope are reported as uncertainty and are never interpreted.',
  'All outputs are model_inferred configuration observations only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function dense(v: unknown): v is readonly unknown[] {
  if (!Array.isArray(v)) return false;
  for (let i = 0; i < v.length; i++) if (!(i in v)) return false;
  return true;
}
function identifier(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length <= 253 &&
    /^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/.test(v)
  );
}
function groupName(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    (v === '' || (v.length <= 253 && /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(v)))
  );
}
function kindKey(v: VeleroResourceKind): string {
  return JSON.stringify([v.group, v.resource]);
}
function resourceKey(v: RequiredVeleroResource): string {
  return JSON.stringify([v.group, v.resource, v.namespace, v.name]);
}
function normalizeKinds(v: unknown): {
  values: readonly VeleroResourceKind[];
  key: string;
  count: number;
} {
  if (!dense(v) || v.length > ITEM_LIMIT) fail();
  const map = new Map<string, VeleroResourceKind>();
  for (const item of v) {
    if (!record(item) || !groupName(item.group) || !identifier(item.resource)) fail();
    const normalized = { group: item.group, resource: item.resource };
    map.set(kindKey(normalized), normalized);
  }
  const values = [...map.values()].sort((a, b) => compare(kindKey(a), kindKey(b)));
  return { values, key: JSON.stringify(values), count: v.length };
}
interface NormalizedBackup {
  ref: VeleroBackupRef;
  state: VeleroBackupState;
  mode: VeleroSelectionMode;
  included: readonly VeleroResourceKind[];
  excluded: readonly VeleroResourceKind[];
  unresolved: boolean;
  scope: VeleroBackupScope;
  selectionKey: string;
}
function selected(b: NormalizedBackup, required: RequiredVeleroResource): boolean {
  const key = kindKey(required);
  return (
    b.mode === 'all' ||
    b.included.some((kind) => kindKey(kind) === key) ||
    b.excluded.some((kind) => kindKey(kind) === key)
  );
}
function resourceOrder(a: RequiredVeleroResource, b: RequiredVeleroResource): number {
  return compare(resourceKey(a), resourceKey(b));
}

export function reviewVeleroResourceCoverage(
  input: VeleroResourceCoverageInput,
): VeleroResourceCoverageReport {
  if (
    !record(input) ||
    typeof input.inventoryComplete !== 'boolean' ||
    !dense(input.requiredResources) ||
    !dense(input.backups) ||
    input.requiredResources.length > ITEM_LIMIT ||
    input.backups.length > ITEM_LIMIT
  )
    fail();
  const required: RequiredVeleroResource[] = [];
  const requiredKeys = new Set<string>();
  for (const item of input.requiredResources) {
    if (
      !record(item) ||
      !groupName(item.group) ||
      !identifier(item.resource) ||
      !identifier(item.namespace) ||
      !identifier(item.name)
    )
      fail();
    const copy = {
      group: item.group,
      resource: item.resource,
      namespace: item.namespace,
      name: item.name,
    };
    const key = resourceKey(copy);
    if (requiredKeys.has(key)) fail();
    requiredKeys.add(key);
    required.push(copy);
  }
  required.sort(resourceOrder);
  let refs = 0;
  const byId = new Map<string, NormalizedBackup[]>();
  for (const item of input.backups) {
    if (
      !record(item) ||
      !identifier(item.backupId) ||
      !['enabled', 'disabled', 'unknown'].includes(item.state as string) ||
      !record(item.selection)
    )
      fail();
    const s = item.selection;
    if (s.mode !== 'all' && s.mode !== 'listed') fail();
    if (
      typeof s.unresolvedSelectors !== 'boolean' ||
      (s.scope !== 'selected-namespaces' && s.scope !== 'uncertain')
    )
      fail();
    const included = normalizeKinds(s.includedResources);
    const excluded = normalizeKinds(s.excludedResources);
    if (s.mode === 'all' && included.values.length !== 0) fail();
    refs += included.count + excluded.count;
    if (refs > REF_LIMIT) fail();
    const selectionKey = JSON.stringify([
      s.mode,
      included.key,
      excluded.key,
      s.unresolvedSelectors,
      s.scope,
    ]);
    const normalized: NormalizedBackup = {
      ref: { backupId: item.backupId },
      state: item.state as VeleroBackupState,
      mode: s.mode,
      included: included.values,
      excluded: excluded.values,
      unresolved: s.unresolvedSelectors,
      scope: s.scope,
      selectionKey,
    };
    const bucket = byId.get(item.backupId);
    if (bucket) bucket.push(normalized);
    else byId.set(item.backupId, [normalized]);
  }
  const conflicts: VeleroBackupIdentityConflict[] = [];
  const active: NormalizedBackup[] = [];
  const conflicting: NormalizedBackup[][] = [];
  for (const observations of byId.values()) {
    const first = observations[0]!;
    const reasons: VeleroBackupConflictReason[] = [];
    if (observations.some((x) => x.state !== first.state)) reasons.push('state-mismatch');
    if (observations.some((x) => x.selectionKey !== first.selectionKey))
      reasons.push('selection-mismatch');
    if (reasons.length) {
      reasons.sort(compare);
      conflicts.push({ backupId: first.ref.backupId, reasons, evidenceLevel: 'model_inferred' });
      conflicting.push(observations);
    } else active.push(first);
  }
  conflicts.sort((a, b) => compare(a.backupId, b.backupId));
  const resources = required.map((resource): VeleroResourceAssessment => {
    const coveringBackups: VeleroBackupRef[] = [];
    const excludedBackups: VeleroBackupRef[] = [];
    const disabledBackups: VeleroBackupRef[] = [];
    const unknownBackups: VeleroBackupRef[] = [];
    const conflictingBackups: VeleroBackupRef[] = [];
    let hasUnresolved = false;
    let hasUncertainScope = false;
    let hasUnknownState = false;
    for (const backup of active) {
      if (!selected(backup, resource)) continue;
      if (backup.state === 'disabled') {
        disabledBackups.push(backup.ref);
        continue;
      }
      if (backup.scope === 'uncertain') {
        unknownBackups.push(backup.ref);
        hasUncertainScope = true;
        continue;
      }
      if (backup.excluded.some((kind) => kindKey(kind) === kindKey(resource))) {
        excludedBackups.push(backup.ref);
        continue;
      }
      if (backup.state === 'unknown') {
        unknownBackups.push(backup.ref);
        hasUnknownState = true;
        continue;
      }
      if (backup.unresolved) {
        unknownBackups.push(backup.ref);
        hasUnresolved = true;
        continue;
      }
      coveringBackups.push(backup.ref);
    }
    for (const observations of conflicting) {
      if (observations.some((backup) => selected(backup, resource)))
        conflictingBackups.push(observations[0]!.ref);
    }
    const sortRefs = (refs: VeleroBackupRef[]) =>
      refs.sort((a, b) => compare(a.backupId, b.backupId));
    sortRefs(coveringBackups);
    sortRefs(excludedBackups);
    sortRefs(disabledBackups);
    sortRefs(unknownBackups);
    sortRefs(conflictingBackups);
    const reasons = new Set<VeleroCoverageUncertaintyReason>();
    if (!input.inventoryComplete) reasons.add('incomplete-inventory');
    if (hasUnresolved) reasons.add('unresolved-selector');
    if (hasUncertainScope) reasons.add('uncertain-scope');
    if (hasUnknownState) reasons.add('unknown-backup-state');
    if (conflictingBackups.length) reasons.add('conflicting-backup-identity');
    const uncertaintyReasons = [...reasons].sort(compare);
    let status: VeleroResourceCoverageStatus;
    if (coveringBackups.length) {
      status = 'covered';
      uncertaintyReasons.length = 0;
    } else if (uncertaintyReasons.length) status = 'unknown';
    else if (excludedBackups.length) status = 'excluded';
    else if (disabledBackups.length) status = 'disabled-only';
    else status = 'absent';
    return {
      ...resource,
      status,
      coveringBackups,
      excludedBackups,
      disabledBackups,
      unknownBackups,
      conflictingBackups,
      uncertaintyReasons,
      evidenceLevel: 'model_inferred',
    };
  });
  return {
    checkerVersion: VELERO_RESOURCE_COVERAGE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    inventoryComplete: input.inventoryComplete,
    resources,
    conflicts,
    limitations: [...LIMITATIONS],
  };
}
