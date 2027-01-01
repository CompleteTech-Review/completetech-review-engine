/** Combined offline evidence that a required target has an active schedule with a resolved destination. */
import {
  reviewBackupSchedules,
  type CoverageUncertaintyReason,
  type ScheduleRef,
} from './backup-schedule-review.js';
import {
  reviewVeleroStorageCoverage,
  type VeleroStorageCoverageReason,
  type VeleroStorageLocationRef,
  type VeleroStorageCoverageAssessment,
} from './velero-storage-coverage.js';

export const VELERO_ACTIVE_DESTINATION_VERSION = '1.0.0';

export interface VeleroActiveDestinationInput {
  readonly revision: string;
  readonly inventoryComplete: boolean;
  readonly requiredTargets: readonly { readonly targetId: string }[];
  readonly inventory?: {
    readonly revision: string;
    readonly complete: boolean;
    readonly locations: readonly {
      readonly namespace: string;
      readonly name: string;
      readonly defaultStatus: 'default' | 'not-default' | 'unknown';
    }[];
  };
  readonly schedules: readonly {
    readonly namespace: string;
    readonly name: string;
    readonly revision: string;
    readonly paused: boolean | 'unknown';
    readonly storageLocationName?: string;
    readonly targets:
      | { readonly kind: 'explicit'; readonly targetIds: readonly string[] }
      | { readonly kind: 'unknown' };
  }[];
}

export type VeleroActiveDestinationReason =
  | CoverageUncertaintyReason
  | VeleroStorageCoverageReason
  | 'schedule-not-active'
  | 'conflicting-destination';

export interface VeleroActiveDestinationSchedule extends ScheduleRef {
  readonly paused: boolean | 'unknown';
  readonly storageStatus: 'observed' | 'missing' | 'unknown' | 'unresolved';
  readonly location?: VeleroStorageLocationRef;
  readonly reasons: readonly VeleroActiveDestinationReason[];
}

export interface VeleroActiveDestinationTarget {
  readonly targetId: string;
  readonly status: 'covered' | 'gap' | 'unknown';
  readonly schedules: readonly VeleroActiveDestinationSchedule[];
  readonly reasons: readonly VeleroActiveDestinationReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroActiveDestinationReport {
  readonly checkerVersion: typeof VELERO_ACTIVE_DESTINATION_VERSION;
  readonly agentId: 'recovery-guard';
  readonly revision: string;
  readonly evidenceLevel: 'model_inferred';
  readonly targets: readonly VeleroActiveDestinationTarget[];
  readonly limitations: readonly string[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function identity(namespace: string, name: string): string {
  return JSON.stringify([namespace, name]);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) if (!(index in value)) return false;
  return true;
}

/** Join required-target schedule coverage and destination evidence for one supplied revision. */
export function reviewVeleroActiveDestination(
  input: VeleroActiveDestinationInput,
): VeleroActiveDestinationReport {
  if (!input || typeof input !== 'object' || !isDenseArray(input.schedules)) fail();
  for (const schedule of input.schedules) {
    if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule)) fail();
  }
  const backup = reviewBackupSchedules({
    inventoryComplete: input.inventoryComplete,
    requiredTargets: input.requiredTargets,
    schedules: input.schedules.map(({ namespace, name, paused, targets }) => ({
      namespace,
      name,
      paused,
      targets,
    })),
  });
  const storage = reviewVeleroStorageCoverage({
    revision: input.revision,
    ...(input.inventory === undefined ? {} : { inventory: input.inventory }),
    schedules: input.schedules.map(
      ({ namespace, name, revision, paused, storageLocationName }) => ({
        namespace,
        name,
        revision,
        paused,
        ...(storageLocationName === undefined ? {} : { storageLocationName }),
      }),
    ),
  });

  const groups = new Map<string, VeleroStorageCoverageAssessment[]>();
  for (const assessment of storage.assessments) {
    const key = identity(assessment.schedule.namespace, assessment.schedule.name);
    const group = groups.get(key);
    if (group) group.push(assessment);
    else groups.set(key, [assessment]);
  }
  const scheduleInputs = new Map<string, VeleroActiveDestinationInput['schedules'][number][]>();
  for (const schedule of input.schedules) {
    const key = identity(schedule.namespace, schedule.name);
    const group = scheduleInputs.get(key);
    if (group) group.push(schedule);
    else scheduleInputs.set(key, [schedule]);
  }
  const conflicted = new Set(
    backup.conflicts.map((entry) => identity(entry.namespace, entry.name)),
  );

  const targets = backup.targets.map((target): VeleroActiveDestinationTarget => {
    const refs = [...target.activeSchedules, ...target.pausedSchedules, ...target.unknownSchedules];
    const scheduleIds = new Map(refs.map((ref) => [identity(ref.namespace, ref.name), ref]));
    for (const conflict of target.conflictingSchedules) {
      scheduleIds.set(identity(conflict.namespace, conflict.name), conflict);
    }
    const reasons = new Set<VeleroActiveDestinationReason>(target.uncertaintyReasons);
    const details: VeleroActiveDestinationSchedule[] = [];
    let hasCoverage = false;
    for (const [key, ref] of scheduleIds) {
      const observations = scheduleInputs.get(key) ?? [];
      const stored = groups.get(key) ?? [];
      const detailReasons = new Set<VeleroActiveDestinationReason>();
      const destinationSignatures = new Set(
        stored.map((entry) =>
          JSON.stringify([
            entry.status,
            entry.reason,
            entry.location?.namespace,
            entry.location?.name,
          ]),
        ),
      );
      const destinationConflict = destinationSignatures.size > 1;
      const assessment = stored[0];
      const observation = observations[0];
      const paused = observation?.paused ?? 'unknown';
      let storageStatus = assessment?.status ?? 'unknown';
      if (destinationConflict) {
        storageStatus = 'unknown';
        detailReasons.add('conflicting-destination');
      }
      if (assessment?.reason) detailReasons.add(assessment.reason);
      if (!observations.some((entry) => entry.revision === input.revision)) {
        detailReasons.add('revision-mismatch');
        storageStatus = 'unknown';
      }
      if (conflicted.has(key)) detailReasons.add('conflicting-schedule-identity');
      const active = target.activeSchedules.some((entry) => entry.id === ref.id);
      if (!active) detailReasons.add('schedule-not-active');
      if (active && !conflicted.has(key) && !destinationConflict && storageStatus === 'observed') {
        hasCoverage = true;
      }
      for (const reason of detailReasons) reasons.add(reason);
      const first = assessment;
      details.push({
        ...ref,
        paused,
        storageStatus,
        ...(first?.location && !destinationConflict ? { location: first.location } : {}),
        reasons: [...detailReasons].sort(compareText),
      });
    }
    details.sort((a, b) => compareText(a.id, b.id));
    const uncertainReasons = new Set<VeleroActiveDestinationReason>([
      'incomplete-inventory',
      'unknown-target-membership',
      'unknown-paused-status',
      'conflicting-schedule-identity',
      'inventory-unavailable',
      'revision-mismatch',
      'ambiguous-default',
      'no-default-evidence',
      'incomplete-inventory',
      'conflicting-destination',
    ]);
    const uncertain =
      [...reasons].some((reason) => uncertainReasons.has(reason)) ||
      details.some(
        (entry) => entry.storageStatus === 'unknown' || entry.storageStatus === 'unresolved',
      );
    const status = hasCoverage ? 'covered' : uncertain ? 'unknown' : 'gap';
    return {
      targetId: target.targetId,
      status,
      schedules: details,
      reasons: [...reasons].sort(compareText),
      evidenceLevel: 'model_inferred',
    };
  });

  return {
    checkerVersion: VELERO_ACTIVE_DESTINATION_VERSION,
    agentId: 'recovery-guard',
    revision: input.revision,
    evidenceLevel: 'model_inferred',
    targets,
    limitations: [
      'This report describes declared configuration coverage only; it does not establish backup success, object availability, or recoverability.',
      'The caller must authenticate and bind requirements, schedule observations, inventory completeness, and revisions to the same snapshot.',
      'Incomplete inventory, unresolved defaults, stale revisions, and contradictory observations remain uncertain.',
    ],
  };
}
