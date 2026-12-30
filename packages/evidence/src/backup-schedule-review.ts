/**
 * Offline RecoveryGuard configuration check over caller-normalized Velero schedule observations.
 * Declared schedule coverage cannot demonstrate backup success, recoverability, or RPO compliance.
 * No cluster access, restore drills, secret material, or inferred objectives are performed.
 */
export const BACKUP_SCHEDULE_REVIEW_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const TARGET_REF_LIMIT = 10000;

export type VeleroSchedulePausedStatus = boolean | 'unknown';

export type VeleroTargetMembership =
  | { readonly kind: 'explicit'; readonly targetIds: readonly string[] }
  | { readonly kind: 'unknown' };

export interface VeleroScheduleObservation {
  readonly namespace: string;
  readonly name: string;
  readonly paused: VeleroSchedulePausedStatus;
  readonly targets: VeleroTargetMembership;
}

export interface RecoveryRequirement {
  readonly targetId: string;
}

export interface BackupScheduleReviewInput {
  readonly inventoryComplete: boolean;
  readonly requiredTargets: readonly RecoveryRequirement[];
  readonly schedules: readonly VeleroScheduleObservation[];
}

export type ScheduleCoverageStatus = 'active' | 'paused-only' | 'absent' | 'unknown';

export type CoverageUncertaintyReason =
  | 'incomplete-inventory'
  | 'unknown-target-membership'
  | 'unknown-paused-status'
  | 'conflicting-schedule-identity';

export type ScheduleConflictReason = 'paused-mismatch' | 'targets-mismatch';

export interface ScheduleRef {
  readonly namespace: string;
  readonly name: string;
  readonly id: string;
}

export interface ScheduleIdentityConflict {
  readonly id: string;
  readonly namespace: string;
  readonly name: string;
  readonly reasons: readonly ScheduleConflictReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface TargetCoverageAssessment {
  readonly targetId: string;
  readonly status: ScheduleCoverageStatus;
  readonly activeSchedules: readonly ScheduleRef[];
  readonly pausedSchedules: readonly ScheduleRef[];
  readonly unknownSchedules: readonly ScheduleRef[];
  readonly conflictingSchedules: readonly ScheduleRef[];
  readonly uncertaintyReasons: readonly CoverageUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface BackupScheduleReviewReport {
  readonly checkerVersion: typeof BACKUP_SCHEDULE_REVIEW_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly targets: readonly TargetCoverageAssessment[];
  readonly conflicts: readonly ScheduleIdentityConflict[];
  readonly unknownMembershipSchedules: readonly ScheduleRef[];
  readonly limitations: readonly string[];
}

const REPORT_LIMITATIONS: readonly string[] = Object.freeze([
  'Declared Velero schedule coverage cannot demonstrate backup success, recoverability, or RPO compliance.',
  'No cluster access, restore drills, backup executions, or secret material inspection were performed.',
  'Required recovery targets must be independently supplied; no recovery objectives are inferred from schedules.',
  'All outputs are model_inferred configuration observations only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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

function scheduleKey(namespace: string, name: string): string {
  return `${namespace}/${name}`;
}

function toScheduleRef(namespace: string, name: string): ScheduleRef {
  return { namespace, name, id: scheduleKey(namespace, name) };
}

function compareScheduleRef(a: ScheduleRef, b: ScheduleRef): number {
  return compareText(a.id, b.id);
}

interface NormalizedSchedule {
  readonly ref: ScheduleRef;
  readonly paused: VeleroSchedulePausedStatus;
  readonly targetsKind: 'explicit' | 'unknown';
  readonly targetIds: readonly string[];
  readonly targetsKey: string;
}

function normalizeTargets(targets: unknown): {
  kind: 'explicit' | 'unknown';
  targetIds: readonly string[];
  key: string;
  rawCount: number;
} {
  if (!isPlainRecord(targets)) fail();
  if (targets.kind === 'unknown') {
    return { kind: 'unknown', targetIds: [], key: 'unknown', rawCount: 0 };
  }
  if (targets.kind !== 'explicit' || !isDenseArray(targets.targetIds)) fail();
  if (targets.targetIds.length > ITEM_LIMIT) fail();
  const unique = new Set<string>();
  for (const id of targets.targetIds) {
    if (!isIdentifier(id)) fail();
    unique.add(id);
  }
  const sorted = [...unique].sort(compareText);
  return {
    kind: 'explicit',
    targetIds: sorted,
    key: `explicit:${JSON.stringify(sorted)}`,
    rawCount: targets.targetIds.length,
  };
}

/**
 * Compares independently supplied required recovery targets against caller-normalized
 * Velero schedule observations. The caller must authenticate and bind the inventory,
 * completeness flag, schedule identities, and recovery requirements to the reviewed snapshot.
 */
export function reviewBackupSchedules(
  input: BackupScheduleReviewInput,
): BackupScheduleReviewReport {
  if (!isPlainRecord(input)) fail();
  if (typeof input.inventoryComplete !== 'boolean') fail();
  if (!isDenseArray(input.requiredTargets) || !isDenseArray(input.schedules)) fail();
  if (input.requiredTargets.length > ITEM_LIMIT || input.schedules.length > ITEM_LIMIT) fail();

  const requiredSet = new Set<string>();
  for (const entry of input.requiredTargets) {
    if (!isPlainRecord(entry) || !isIdentifier(entry.targetId)) fail();
    if (requiredSet.has(entry.targetId)) fail();
    requiredSet.add(entry.targetId);
  }

  let totalTargetRefs = 0;
  const byScheduleId = new Map<string, NormalizedSchedule[]>();
  for (const entry of input.schedules) {
    if (!isPlainRecord(entry)) fail();
    if (!isIdentifier(entry.namespace) || !isIdentifier(entry.name)) fail();
    if (entry.paused !== true && entry.paused !== false && entry.paused !== 'unknown') fail();
    const targets = normalizeTargets(entry.targets);
    totalTargetRefs += targets.rawCount;
    if (totalTargetRefs > TARGET_REF_LIMIT) fail();

    const ref = toScheduleRef(entry.namespace, entry.name);
    const normalized: NormalizedSchedule = {
      ref,
      paused: entry.paused,
      targetsKind: targets.kind,
      targetIds: targets.targetIds,
      targetsKey: targets.key,
    };
    const bucket = byScheduleId.get(ref.id);
    if (bucket) bucket.push(normalized);
    else byScheduleId.set(ref.id, [normalized]);
  }

  const conflicts: ScheduleIdentityConflict[] = [];
  const unknownMembershipSchedules: ScheduleRef[] = [];
  const activeByTarget = new Map<string, ScheduleRef[]>();
  const pausedByTarget = new Map<string, ScheduleRef[]>();
  const unknownPausedByTarget = new Map<string, ScheduleRef[]>();
  const conflictingByTarget = new Map<string, ScheduleRef[]>();

  const pushRef = (map: Map<string, ScheduleRef[]>, targetId: string, ref: ScheduleRef) => {
    const list = map.get(targetId);
    if (list) list.push(ref);
    else map.set(targetId, [ref]);
  };

  for (const observations of byScheduleId.values()) {
    const first = observations[0]!;
    const pausedMismatch = observations.some((obs) => obs.paused !== first.paused);
    const targetsMismatch = observations.some((obs) => obs.targetsKey !== first.targetsKey);

    if (pausedMismatch || targetsMismatch) {
      const reasons: ScheduleConflictReason[] = [];
      if (pausedMismatch) reasons.push('paused-mismatch');
      if (targetsMismatch) reasons.push('targets-mismatch');
      reasons.sort(compareText);
      conflicts.push({
        id: first.ref.id,
        namespace: first.ref.namespace,
        name: first.ref.name,
        reasons,
        evidenceLevel: 'model_inferred',
      });

      const affectedTargets = new Set<string>();
      let hasUnknownMembership = false;
      for (const obs of observations) {
        if (obs.targetsKind === 'unknown') hasUnknownMembership = true;
        else for (const targetId of obs.targetIds) affectedTargets.add(targetId);
      }
      if (hasUnknownMembership) unknownMembershipSchedules.push(first.ref);
      for (const targetId of affectedTargets) {
        pushRef(conflictingByTarget, targetId, first.ref);
      }
      continue;
    }

    if (first.targetsKind === 'unknown') {
      unknownMembershipSchedules.push(first.ref);
      continue;
    }

    for (const targetId of first.targetIds) {
      if (first.paused === false) pushRef(activeByTarget, targetId, first.ref);
      else if (first.paused === true) pushRef(pausedByTarget, targetId, first.ref);
      else pushRef(unknownPausedByTarget, targetId, first.ref);
    }
  }

  conflicts.sort((a, b) => compareText(a.id, b.id));
  unknownMembershipSchedules.sort(compareScheduleRef);

  const sortedRequired = [...requiredSet].sort(compareText);
  const targets: TargetCoverageAssessment[] = sortedRequired.map((targetId) => {
    const activeSchedules = [...(activeByTarget.get(targetId) ?? [])].sort(compareScheduleRef);
    const pausedSchedules = [...(pausedByTarget.get(targetId) ?? [])].sort(compareScheduleRef);
    const unknownPaused = [...(unknownPausedByTarget.get(targetId) ?? [])].sort(compareScheduleRef);
    const conflictingSchedules = [...(conflictingByTarget.get(targetId) ?? [])].sort(
      compareScheduleRef,
    );

    if (activeSchedules.length > 0) {
      return {
        targetId,
        status: 'active',
        activeSchedules,
        pausedSchedules,
        unknownSchedules: unknownPaused,
        conflictingSchedules,
        uncertaintyReasons: [],
        evidenceLevel: 'model_inferred',
      };
    }

    const uncertaintyReasons = new Set<CoverageUncertaintyReason>();
    const unknownSchedules: ScheduleRef[] = [...unknownPaused];

    if (!input.inventoryComplete) {
      uncertaintyReasons.add('incomplete-inventory');
    }
    if (unknownPaused.length > 0) {
      uncertaintyReasons.add('unknown-paused-status');
    }
    if (conflictingSchedules.length > 0) {
      uncertaintyReasons.add('conflicting-schedule-identity');
    }
    if (unknownMembershipSchedules.length > 0) {
      uncertaintyReasons.add('unknown-target-membership');
      unknownSchedules.push(...unknownMembershipSchedules);
    }

    unknownSchedules.sort(compareScheduleRef);
    const sortedReasons = [...uncertaintyReasons].sort(compareText);

    let status: ScheduleCoverageStatus;
    if (sortedReasons.length > 0) {
      status = 'unknown';
    } else if (pausedSchedules.length > 0) {
      status = 'paused-only';
    } else {
      status = 'absent';
    }

    return {
      targetId,
      status,
      activeSchedules,
      pausedSchedules,
      unknownSchedules,
      conflictingSchedules,
      uncertaintyReasons: sortedReasons,
      evidenceLevel: 'model_inferred',
    };
  });

  return {
    checkerVersion: BACKUP_SCHEDULE_REVIEW_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    inventoryComplete: input.inventoryComplete,
    targets,
    conflicts,
    unknownMembershipSchedules,
    limitations: [...REPORT_LIMITATIONS],
  };
}
