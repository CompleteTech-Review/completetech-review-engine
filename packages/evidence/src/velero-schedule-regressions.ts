import {
  reviewBackupSchedules,
  type BackupScheduleReviewReport,
  type ScheduleRef,
  type VeleroScheduleObservation,
  type CoverageUncertaintyReason,
} from './backup-schedule-review.js';

export type { VeleroScheduleObservation } from './backup-schedule-review.js';

export const VELERO_SCHEDULE_REGRESSIONS_VERSION = '1.0.0';

export interface VeleroScheduleInventory {
  readonly inventoryComplete: boolean;
  readonly schedules: readonly VeleroScheduleObservation[];
}

export interface VeleroScheduleRegressionInput {
  readonly requiredTargets: readonly { readonly targetId: string }[];
  readonly baseline: VeleroScheduleInventory;
  readonly current: VeleroScheduleInventory;
}

export interface VeleroScheduleRegression {
  readonly targetId: string;
  readonly outcome: 'paused-only' | 'absent' | 'unknown';
  readonly baselineActiveSchedules: readonly ScheduleRef[];
  readonly currentPausedSchedules: readonly ScheduleRef[];
  readonly currentUnknownSchedules: readonly ScheduleRef[];
  readonly currentConflictingSchedules: readonly ScheduleRef[];
  readonly uncertaintyReasons: readonly CoverageUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroScheduleRegressionReport {
  readonly checkerVersion: typeof VELERO_SCHEDULE_REGRESSIONS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly baselineInventoryComplete: boolean;
  readonly currentInventoryComplete: boolean;
  readonly regressions: readonly VeleroScheduleRegression[];
  readonly limitations: readonly string[];
}

/** Compares two caller-normalized inventories against the same independent target list. */
export function reviewVeleroScheduleRegressions(
  input: VeleroScheduleRegressionInput,
): VeleroScheduleRegressionReport {
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  if (
    !isRecord(input) ||
    !isRecord(input.baseline) ||
    !isRecord(input.current) ||
    !Array.isArray(input.requiredTargets)
  ) {
    throw new Error('invalid normalized input');
  }

  const review = (inventory: VeleroScheduleInventory): BackupScheduleReviewReport =>
    reviewBackupSchedules({
      inventoryComplete: inventory.inventoryComplete,
      requiredTargets: input.requiredTargets,
      schedules: inventory.schedules,
    });

  const baseline = review(input.baseline);
  const current = review(input.current);
  const baselineByTarget = new Map(baseline.targets.map((target) => [target.targetId, target]));
  const regressions: VeleroScheduleRegression[] = [];

  for (const now of current.targets) {
    const before = baselineByTarget.get(now.targetId);
    if (!before || before.status !== 'active' || now.status === 'active') continue;
    regressions.push({
      targetId: now.targetId,
      outcome: now.status,
      baselineActiveSchedules: before.activeSchedules,
      currentPausedSchedules: now.pausedSchedules,
      currentUnknownSchedules: now.unknownSchedules,
      currentConflictingSchedules: now.conflictingSchedules,
      uncertaintyReasons: now.uncertaintyReasons,
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    checkerVersion: VELERO_SCHEDULE_REGRESSIONS_VERSION,
    evidenceLevel: 'model_inferred',
    baselineInventoryComplete: baseline.inventoryComplete,
    currentInventoryComplete: current.inventoryComplete,
    regressions,
    limitations: [
      'Schedule declarations do not establish backup success, retention, RPO, or recovery readiness.',
      'Inventories, completeness assertions, and required targets are caller supplied and not authenticated here.',
      'No cron expressions are parsed, and no cluster, tool, CI, or shared export is accessed.',
    ],
  };
}
