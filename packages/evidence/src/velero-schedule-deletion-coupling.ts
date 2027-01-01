/**
 * Offline RecoveryGuard check that identifies configured Velero backup coverage
 * newly dependent on the continued existence of a schedule object under a
 * caller-supplied removal or replacement scenario.
 *
 * Uses explicit caller-resolved schedule ownership settings, stable schedule
 * identities `(namespace, name, uid)`, explicit target bindings, and separate
 * existing-backup ownership vs future-backup schedule settings.
 *
 * Outputs are `model_inferred` configuration observations only. No Kubernetes
 * access, deletion operations, or claims about stored backup contents are made.
 */
export const VELERO_SCHEDULE_DELETION_COUPLING_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const TARGET_REF_LIMIT = 10000;

export interface VeleroScheduleIdentity {
  readonly namespace: string;
  readonly name: string;
  readonly uid: string;
}

export interface VeleroBackupIdentity {
  readonly namespace: string;
  readonly name: string;
  readonly uid: string;
}

export type VeleroFutureBackupOwnership = 'owned' | 'independent' | 'unknown';

export type VeleroExistingBackupOwnership = VeleroScheduleIdentity | null | 'unknown';

export type VeleroDeletionTargetMembership =
  | { readonly kind: 'explicit'; readonly targetIds: readonly string[] }
  | { readonly kind: 'unknown' };

export interface VeleroDeletionScheduleObservation {
  readonly namespace: string;
  readonly name: string;
  readonly uid: string;
  readonly paused: boolean | 'unknown';
  readonly futureBackupOwnership: VeleroFutureBackupOwnership;
  readonly targets: VeleroDeletionTargetMembership;
}

export interface VeleroBackupObservation {
  readonly namespace: string;
  readonly name: string;
  readonly uid: string;
  readonly ownerSchedule: VeleroExistingBackupOwnership;
  readonly targets: VeleroDeletionTargetMembership;
}

export interface VeleroDeletionCouplingInventory {
  readonly inventoryComplete: boolean;
  readonly schedules: readonly VeleroDeletionScheduleObservation[];
  readonly backups: readonly VeleroBackupObservation[];
}

export type VeleroScheduleScenario =
  | {
      readonly kind: 'remove';
      readonly schedules: readonly VeleroScheduleIdentity[];
    }
  | {
      readonly kind: 'replace';
      readonly removed: readonly VeleroScheduleIdentity[];
      readonly replacements?: readonly VeleroScheduleIdentity[];
    };

export interface VeleroScheduleDeletionCouplingInput {
  readonly requiredTargets: readonly { readonly targetId: string }[];
  readonly scenario: VeleroScheduleScenario;
  readonly baseline: VeleroDeletionCouplingInventory;
  readonly current: VeleroDeletionCouplingInventory;
}

export type VeleroDeletionExposureStatus =
  | 'all-candidates-owner-deleted'
  | 'newly-coupled-to-schedule'
  | 'future-backups-newly-coupled'
  | 'independent-survivor-present'
  | 'unresolved'
  | 'no-baseline-independent-coverage';

export type VeleroDeletionUncertaintyReason =
  | 'incomplete-inventory'
  | 'unknown-backup-ownership'
  | 'unknown-future-ownership'
  | 'unknown-paused-status'
  | 'unknown-target-membership'
  | 'conflicting-schedule-identity'
  | 'conflicting-backup-identity';

export type VeleroDeletionConflictReason =
  'paused-mismatch' | 'future-ownership-mismatch' | 'owner-mismatch' | 'targets-mismatch';

export interface VeleroDeletionIdentityConflict {
  readonly snapshot: 'baseline' | 'current';
  readonly kind: 'schedule' | 'backup';
  readonly namespace: string;
  readonly name: string;
  readonly uid: string;
  readonly reasons: readonly VeleroDeletionConflictReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroTargetDeletionCouplingAssessment {
  readonly targetId: string;
  readonly status: VeleroDeletionExposureStatus;
  readonly allPreviousIndependentCandidatesOwnerDeleted: boolean;
  readonly existingBackupOwnershipChanged: boolean;
  readonly futureBackupOwnershipChanged: boolean;
  readonly ownerDeletedBackups: readonly VeleroBackupIdentity[];
  readonly survivingScheduleOwnedBackups: readonly VeleroBackupIdentity[];
  readonly independentBackups: readonly VeleroBackupIdentity[];
  readonly unknownOwnershipBackups: readonly VeleroBackupIdentity[];
  readonly activeOwnedSchedules: readonly VeleroScheduleIdentity[];
  readonly activeIndependentSchedules: readonly VeleroScheduleIdentity[];
  readonly pausedSchedules: readonly VeleroScheduleIdentity[];
  readonly uncertaintyReasons: readonly VeleroDeletionUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroScheduleDeletionCouplingReport {
  readonly checkerVersion: typeof VELERO_SCHEDULE_DELETION_COUPLING_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly baselineInventoryComplete: boolean;
  readonly currentInventoryComplete: boolean;
  readonly removedSchedules: readonly VeleroScheduleIdentity[];
  readonly replacementSchedules: readonly VeleroScheduleIdentity[];
  readonly targets: readonly VeleroTargetDeletionCouplingAssessment[];
  readonly conflicts: readonly VeleroDeletionIdentityConflict[];
  readonly limitations: readonly string[];
}

const REPORT_LIMITATIONS: readonly string[] = Object.freeze([
  'Owner-deletion coupling reflects caller-declared configuration semantics only and does not verify stored backup contents, retention, or recoverability.',
  'Existing backup ownership is evaluated separately from schedule settings that apply only to future backups.',
  'Stable schedule and backup identities, ownership settings, target bindings, scenarios, and completeness flags are caller supplied and not authenticated here.',
  'No Kubernetes API access, deletion operations, restore drills, or CI checks were performed.',
  'All outputs are model_inferred configuration observations only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) return false;
  }
  return true;
}

function identityKey(id: {
  readonly namespace: string;
  readonly name: string;
  readonly uid: string;
}): string {
  return JSON.stringify([id.namespace, id.name, id.uid]);
}

function compareIdentity(
  left: { readonly namespace: string; readonly name: string; readonly uid: string },
  right: { readonly namespace: string; readonly name: string; readonly uid: string },
): number {
  return (
    compareText(left.namespace, right.namespace) ||
    compareText(left.name, right.name) ||
    compareText(left.uid, right.uid)
  );
}

function parseIdentity(value: unknown): VeleroScheduleIdentity {
  if (!isPlainRecord(value)) fail();
  if (!isIdentifier(value.namespace) || !isIdentifier(value.name) || !isIdentifier(value.uid)) {
    fail();
  }
  return { namespace: value.namespace, name: value.name, uid: value.uid };
}

function parseTargets(value: unknown): {
  readonly kind: 'explicit' | 'unknown';
  readonly targetIds: readonly string[];
  readonly key: string;
  readonly rawCount: number;
} {
  if (!isPlainRecord(value)) fail();
  if (value.kind === 'unknown') {
    return { kind: 'unknown', targetIds: [], key: 'unknown', rawCount: 0 };
  }
  if (value.kind !== 'explicit' || !isDenseArray(value.targetIds)) fail();
  if (value.targetIds.length > ITEM_LIMIT) fail();
  const unique = new Set<string>();
  for (const targetId of value.targetIds) {
    if (!isIdentifier(targetId)) fail();
    unique.add(targetId);
  }
  const sorted = [...unique].sort(compareText);
  return {
    kind: 'explicit',
    targetIds: sorted,
    key: `explicit:${JSON.stringify(sorted)}`,
    rawCount: value.targetIds.length,
  };
}

interface NormalizedSchedule {
  readonly id: VeleroScheduleIdentity;
  readonly key: string;
  readonly paused: boolean | 'unknown';
  readonly futureBackupOwnership: VeleroFutureBackupOwnership;
  readonly targetsKind: 'explicit' | 'unknown';
  readonly targetIds: readonly string[];
  readonly targetsKey: string;
}

interface NormalizedBackup {
  readonly id: VeleroBackupIdentity;
  readonly key: string;
  readonly ownerSchedule: VeleroExistingBackupOwnership;
  readonly ownerKey: string;
  readonly targetsKind: 'explicit' | 'unknown';
  readonly targetIds: readonly string[];
  readonly targetsKey: string;
}

interface NormalizedInventory {
  readonly inventoryComplete: boolean;
  readonly conflicts: readonly VeleroDeletionIdentityConflict[];
  readonly schedulesByTarget: ReadonlyMap<string, readonly NormalizedSchedule[]>;
  readonly backupsByTarget: ReadonlyMap<string, readonly NormalizedBackup[]>;
  readonly hasUnknownTargetMembershipSchedule: boolean;
  readonly hasUnknownTargetMembershipBackup: boolean;
  readonly conflictedTargets: ReadonlyMap<string, ReadonlySet<VeleroDeletionUncertaintyReason>>;
  readonly globalConflictReasons: ReadonlySet<VeleroDeletionUncertaintyReason>;
}

function pushToMap<T>(map: Map<string, T[]>, key: string, item: T): void {
  const existing = map.get(key);
  if (existing) existing.push(item);
  else map.set(key, [item]);
}

function addUncertainty(
  map: Map<string, Set<VeleroDeletionUncertaintyReason>>,
  targetId: string,
  reason: VeleroDeletionUncertaintyReason,
): void {
  const existing = map.get(targetId);
  if (existing) existing.add(reason);
  else map.set(targetId, new Set([reason]));
}

function normalizeInventory(snapshot: 'baseline' | 'current', raw: unknown): NormalizedInventory {
  if (!isPlainRecord(raw)) fail();
  if (typeof raw.inventoryComplete !== 'boolean') fail();
  if (!isDenseArray(raw.schedules) || !isDenseArray(raw.backups)) fail();
  if (raw.schedules.length > ITEM_LIMIT || raw.backups.length > ITEM_LIMIT) fail();

  let totalTargetRefs = 0;
  const schedulesByKey = new Map<string, NormalizedSchedule[]>();
  for (const entry of raw.schedules) {
    if (!isPlainRecord(entry)) fail();
    const id = parseIdentity(entry);
    if (entry.paused !== true && entry.paused !== false && entry.paused !== 'unknown') fail();
    if (
      entry.futureBackupOwnership !== 'owned' &&
      entry.futureBackupOwnership !== 'independent' &&
      entry.futureBackupOwnership !== 'unknown'
    ) {
      fail();
    }
    const targets = parseTargets(entry.targets);
    totalTargetRefs += targets.rawCount;
    if (totalTargetRefs > TARGET_REF_LIMIT) fail();

    const key = identityKey(id);
    pushToMap(schedulesByKey, key, {
      id,
      key,
      paused: entry.paused,
      futureBackupOwnership: entry.futureBackupOwnership,
      targetsKind: targets.kind,
      targetIds: targets.targetIds,
      targetsKey: targets.key,
    });
  }

  const backupsByKey = new Map<string, NormalizedBackup[]>();
  for (const entry of raw.backups) {
    if (!isPlainRecord(entry)) fail();
    const id = parseIdentity(entry);
    let ownerSchedule: VeleroExistingBackupOwnership;
    let ownerKey: string;
    if (entry.ownerSchedule === null) {
      ownerSchedule = null;
      ownerKey = 'null';
    } else if (entry.ownerSchedule === 'unknown') {
      ownerSchedule = 'unknown';
      ownerKey = 'unknown';
    } else {
      ownerSchedule = parseIdentity(entry.ownerSchedule);
      ownerKey = `schedule:${identityKey(ownerSchedule)}`;
    }
    const targets = parseTargets(entry.targets);
    totalTargetRefs += targets.rawCount;
    if (totalTargetRefs > TARGET_REF_LIMIT) fail();

    const key = identityKey(id);
    pushToMap(backupsByKey, key, {
      id,
      key,
      ownerSchedule,
      ownerKey,
      targetsKind: targets.kind,
      targetIds: targets.targetIds,
      targetsKey: targets.key,
    });
  }

  const conflicts: VeleroDeletionIdentityConflict[] = [];
  const schedulesByTarget = new Map<string, NormalizedSchedule[]>();
  const backupsByTarget = new Map<string, NormalizedBackup[]>();
  const conflictedTargets = new Map<string, Set<VeleroDeletionUncertaintyReason>>();
  const globalConflictReasons = new Set<VeleroDeletionUncertaintyReason>();
  let hasUnknownTargetMembershipSchedule = false;
  let hasUnknownTargetMembershipBackup = false;

  for (const observations of schedulesByKey.values()) {
    const first = observations[0]!;
    const pausedMismatch = observations.some((obs) => obs.paused !== first.paused);
    const ownershipMismatch = observations.some(
      (obs) => obs.futureBackupOwnership !== first.futureBackupOwnership,
    );
    const targetsMismatch = observations.some((obs) => obs.targetsKey !== first.targetsKey);

    if (pausedMismatch || ownershipMismatch || targetsMismatch) {
      const reasons: VeleroDeletionConflictReason[] = [];
      if (pausedMismatch) reasons.push('paused-mismatch');
      if (ownershipMismatch) reasons.push('future-ownership-mismatch');
      if (targetsMismatch) reasons.push('targets-mismatch');
      reasons.sort(compareText);
      conflicts.push({
        snapshot,
        kind: 'schedule',
        namespace: first.id.namespace,
        name: first.id.name,
        uid: first.id.uid,
        reasons,
        evidenceLevel: 'model_inferred',
      });
      const affected = new Set<string>();
      let touchesUnknown = false;
      for (const obs of observations) {
        if (obs.targetsKind === 'unknown') touchesUnknown = true;
        else for (const targetId of obs.targetIds) affected.add(targetId);
      }
      if (touchesUnknown) {
        hasUnknownTargetMembershipSchedule = true;
        globalConflictReasons.add('conflicting-schedule-identity');
      }
      for (const targetId of affected) {
        addUncertainty(conflictedTargets, targetId, 'conflicting-schedule-identity');
      }
      continue;
    }

    if (first.targetsKind === 'unknown') {
      hasUnknownTargetMembershipSchedule = true;
      continue;
    }
    for (const targetId of first.targetIds) {
      pushToMap(schedulesByTarget, targetId, first);
    }
  }

  for (const observations of backupsByKey.values()) {
    const first = observations[0]!;
    const ownerMismatch = observations.some((obs) => obs.ownerKey !== first.ownerKey);
    const targetsMismatch = observations.some((obs) => obs.targetsKey !== first.targetsKey);

    if (ownerMismatch || targetsMismatch) {
      const reasons: VeleroDeletionConflictReason[] = [];
      if (ownerMismatch) reasons.push('owner-mismatch');
      if (targetsMismatch) reasons.push('targets-mismatch');
      reasons.sort(compareText);
      conflicts.push({
        snapshot,
        kind: 'backup',
        namespace: first.id.namespace,
        name: first.id.name,
        uid: first.id.uid,
        reasons,
        evidenceLevel: 'model_inferred',
      });
      const affected = new Set<string>();
      let touchesUnknown = false;
      for (const obs of observations) {
        if (obs.targetsKind === 'unknown') touchesUnknown = true;
        else for (const targetId of obs.targetIds) affected.add(targetId);
      }
      if (touchesUnknown) {
        hasUnknownTargetMembershipBackup = true;
        globalConflictReasons.add('conflicting-backup-identity');
      }
      for (const targetId of affected) {
        addUncertainty(conflictedTargets, targetId, 'conflicting-backup-identity');
      }
      continue;
    }

    if (first.targetsKind === 'unknown') {
      hasUnknownTargetMembershipBackup = true;
      continue;
    }
    for (const targetId of first.targetIds) {
      pushToMap(backupsByTarget, targetId, first);
    }
  }

  return {
    inventoryComplete: raw.inventoryComplete,
    conflicts,
    schedulesByTarget,
    backupsByTarget,
    hasUnknownTargetMembershipSchedule,
    hasUnknownTargetMembershipBackup,
    conflictedTargets,
    globalConflictReasons,
  };
}

function parseScenario(raw: unknown): {
  readonly removed: readonly VeleroScheduleIdentity[];
  readonly replacements: readonly VeleroScheduleIdentity[];
  readonly removedKeys: ReadonlySet<string>;
} {
  if (!isPlainRecord(raw)) fail();
  const dedupe = (list: unknown): VeleroScheduleIdentity[] => {
    if (!isDenseArray(list) || list.length > ITEM_LIMIT) fail();
    const byKey = new Map<string, VeleroScheduleIdentity>();
    for (const item of list) {
      const id = parseIdentity(item);
      byKey.set(identityKey(id), id);
    }
    return [...byKey.values()].sort(compareIdentity);
  };

  if (raw.kind === 'remove') {
    const removed = dedupe(raw.schedules);
    return {
      removed,
      replacements: [],
      removedKeys: new Set(removed.map(identityKey)),
    };
  }

  if (raw.kind === 'replace') {
    const removed = dedupe(raw.removed);
    const replacements = raw.replacements === undefined ? [] : dedupe(raw.replacements);
    return {
      removed,
      replacements,
      removedKeys: new Set(removed.map(identityKey)),
    };
  }

  fail();
}

function compareConflict(
  left: VeleroDeletionIdentityConflict,
  right: VeleroDeletionIdentityConflict,
): number {
  return (
    compareText(left.snapshot, right.snapshot) ||
    compareText(left.kind, right.kind) ||
    compareIdentity(left, right)
  );
}

/**
 * Evaluates whether configured Velero backup coverage for each independently supplied
 * required target newly depends on the continued existence of a schedule object under
 * the supplied removal or replacement scenario.
 */
export function reviewVeleroScheduleDeletionCoupling(
  input: VeleroScheduleDeletionCouplingInput,
): VeleroScheduleDeletionCouplingReport {
  if (!isPlainRecord(input)) fail();
  if (!isDenseArray(input.requiredTargets) || input.requiredTargets.length > ITEM_LIMIT) fail();

  const requiredSet = new Set<string>();
  for (const entry of input.requiredTargets) {
    if (!isPlainRecord(entry) || !isIdentifier(entry.targetId)) fail();
    if (requiredSet.has(entry.targetId)) fail();
    requiredSet.add(entry.targetId);
  }

  const scenario = parseScenario(input.scenario);
  const baseline = normalizeInventory('baseline', input.baseline);
  const current = normalizeInventory('current', input.current);

  const conflicts = [...baseline.conflicts, ...current.conflicts].sort(compareConflict);
  const sortedTargets = [...requiredSet].sort(compareText);

  const targets: VeleroTargetDeletionCouplingAssessment[] = sortedTargets.map((targetId) => {
    const baseBackups = baseline.backupsByTarget.get(targetId) ?? [];
    const baseSchedules = baseline.schedulesByTarget.get(targetId) ?? [];
    const curBackups = current.backupsByTarget.get(targetId) ?? [];
    const curSchedules = current.schedulesByTarget.get(targetId) ?? [];

    const baselineIndependentBackups = baseBackups.filter((b) => b.ownerSchedule === null);
    const baselineActiveIndependentSchedules = baseSchedules.filter(
      (s) => s.paused === false && s.futureBackupOwnership === 'independent',
    );
    const baselineActiveOwnedSchedules = baseSchedules.filter(
      (s) => s.paused === false && s.futureBackupOwnership === 'owned',
    );

    const ownerDeletedBackups: VeleroBackupIdentity[] = [];
    const survivingScheduleOwnedBackups: VeleroBackupIdentity[] = [];
    const independentBackups: VeleroBackupIdentity[] = [];
    const unknownOwnershipBackups: VeleroBackupIdentity[] = [];

    for (const backup of curBackups) {
      if (backup.ownerSchedule === null) {
        independentBackups.push(backup.id);
      } else if (backup.ownerSchedule === 'unknown') {
        unknownOwnershipBackups.push(backup.id);
      } else if (scenario.removedKeys.has(identityKey(backup.ownerSchedule))) {
        ownerDeletedBackups.push(backup.id);
      } else {
        survivingScheduleOwnedBackups.push(backup.id);
      }
    }

    ownerDeletedBackups.sort(compareIdentity);
    survivingScheduleOwnedBackups.sort(compareIdentity);
    independentBackups.sort(compareIdentity);
    unknownOwnershipBackups.sort(compareIdentity);

    const activeOwnedSchedules: VeleroScheduleIdentity[] = [];
    const activeIndependentSchedules: VeleroScheduleIdentity[] = [];
    const pausedSchedules: VeleroScheduleIdentity[] = [];
    const uncertaintyReasons = new Set<VeleroDeletionUncertaintyReason>();

    if (!baseline.inventoryComplete || !current.inventoryComplete) {
      uncertaintyReasons.add('incomplete-inventory');
    }
    if (
      baseline.hasUnknownTargetMembershipSchedule ||
      baseline.hasUnknownTargetMembershipBackup ||
      current.hasUnknownTargetMembershipSchedule ||
      current.hasUnknownTargetMembershipBackup
    ) {
      uncertaintyReasons.add('unknown-target-membership');
    }
    for (const reason of baseline.globalConflictReasons) uncertaintyReasons.add(reason);
    for (const reason of current.globalConflictReasons) uncertaintyReasons.add(reason);
    for (const reason of baseline.conflictedTargets.get(targetId) ?? []) {
      uncertaintyReasons.add(reason);
    }
    for (const reason of current.conflictedTargets.get(targetId) ?? []) {
      uncertaintyReasons.add(reason);
    }
    if (unknownOwnershipBackups.length > 0) {
      uncertaintyReasons.add('unknown-backup-ownership');
    }
    if (baseBackups.some((b) => b.ownerSchedule === 'unknown')) {
      uncertaintyReasons.add('unknown-backup-ownership');
    }

    for (const schedule of curSchedules) {
      if (schedule.paused === 'unknown') {
        uncertaintyReasons.add('unknown-paused-status');
      } else if (schedule.paused === true) {
        pausedSchedules.push(schedule.id);
      } else if (schedule.futureBackupOwnership === 'owned') {
        activeOwnedSchedules.push(schedule.id);
      } else if (schedule.futureBackupOwnership === 'independent') {
        activeIndependentSchedules.push(schedule.id);
      } else {
        uncertaintyReasons.add('unknown-future-ownership');
      }
    }

    for (const schedule of baseSchedules) {
      if (schedule.paused === 'unknown') uncertaintyReasons.add('unknown-paused-status');
      if (schedule.futureBackupOwnership === 'unknown') {
        uncertaintyReasons.add('unknown-future-ownership');
      }
    }

    activeOwnedSchedules.sort(compareIdentity);
    activeIndependentSchedules.sort(compareIdentity);
    pausedSchedules.sort(compareIdentity);

    const existingBackupOwnershipChanged =
      baselineIndependentBackups.length > 0 &&
      independentBackups.length === 0 &&
      (ownerDeletedBackups.length > 0 || survivingScheduleOwnedBackups.length > 0);

    const futureBackupOwnershipChanged =
      activeOwnedSchedules.length > 0 &&
      activeIndependentSchedules.length === 0 &&
      (baselineActiveIndependentSchedules.length > 0 || baselineActiveOwnedSchedules.length === 0);

    const sortedReasons = [...uncertaintyReasons].sort(compareText);
    const hasBaselineIndependentBackup = baselineIndependentBackups.length > 0;
    const hasBaselineIndependentFuture = baselineActiveIndependentSchedules.length > 0;
    const hasIndependentSurvivor = independentBackups.length > 0;
    const hasSurvivingScheduleBackup = survivingScheduleOwnedBackups.length > 0;
    const allCurrentCandidatesDeleted =
      ownerDeletedBackups.length > 0 && !hasIndependentSurvivor && !hasSurvivingScheduleBackup;

    let status: VeleroDeletionExposureStatus;
    let allPreviousIndependentCandidatesOwnerDeleted = false;

    if (sortedReasons.length > 0) {
      status = 'unresolved';
    } else if (hasBaselineIndependentBackup && allCurrentCandidatesDeleted) {
      status = 'all-candidates-owner-deleted';
      allPreviousIndependentCandidatesOwnerDeleted = true;
    } else if (hasIndependentSurvivor) {
      status = 'independent-survivor-present';
    } else if (
      (hasBaselineIndependentBackup || hasBaselineIndependentFuture) &&
      (hasSurvivingScheduleBackup || ownerDeletedBackups.length > 0)
    ) {
      status = 'newly-coupled-to-schedule';
    } else if (futureBackupOwnershipChanged && curBackups.length === 0) {
      status = 'future-backups-newly-coupled';
    } else if (!hasBaselineIndependentBackup && !hasBaselineIndependentFuture) {
      status = 'no-baseline-independent-coverage';
    } else {
      status = 'unresolved';
    }

    return {
      targetId,
      status,
      allPreviousIndependentCandidatesOwnerDeleted,
      existingBackupOwnershipChanged,
      futureBackupOwnershipChanged,
      ownerDeletedBackups,
      survivingScheduleOwnedBackups,
      independentBackups,
      unknownOwnershipBackups,
      activeOwnedSchedules,
      activeIndependentSchedules,
      pausedSchedules,
      uncertaintyReasons: sortedReasons,
      evidenceLevel: 'model_inferred',
    };
  });

  return {
    checkerVersion: VELERO_SCHEDULE_DELETION_COUPLING_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    baselineInventoryComplete: baseline.inventoryComplete,
    currentInventoryComplete: current.inventoryComplete,
    removedSchedules: scenario.removed,
    replacementSchedules: scenario.replacements,
    targets,
    conflicts,
    limitations: [...REPORT_LIMITATIONS],
  };
}
