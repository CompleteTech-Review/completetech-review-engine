/** Offline composition of normalized Velero volume inclusion and retention reviews. */
import {
  reviewVeleroRetentionObjectives,
  type VeleroRetentionObjectivesInput,
} from './velero-retention-objectives.js';
import {
  reviewVeleroVolumeCoverage,
  type VeleroVolumeCoverageInput,
  type VeleroScheduleRef,
} from './velero-volume-coverage.js';

export const VELERO_VOLUME_RETENTION_FIT_VERSION = '1.0.0';

export interface VeleroVolumeRetentionFitInput {
  readonly volumeCoverage: VeleroVolumeCoverageInput;
  readonly retentionObjectives: VeleroRetentionObjectivesInput;
}

export interface VeleroVolumeRetentionFitAssessment {
  readonly volume: VeleroVolumeCoverageInput['requiredVolumes'][number];
  readonly status: 'meets-objective' | 'shortfall' | 'unknown' | 'uncovered';
  readonly qualifyingSchedules: readonly VeleroScheduleRef[];
  readonly shortfallSchedules: readonly VeleroScheduleRef[];
  readonly unknownSchedules: readonly VeleroScheduleRef[];
  readonly uncertaintyReasons: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroVolumeRetentionFitReport {
  readonly checkerVersion: typeof VELERO_VOLUME_RETENTION_FIT_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroVolumeRetentionFitAssessment[];
  readonly limitations: readonly string[];
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: VeleroScheduleRef) => JSON.stringify([ref.namespace, ref.name]);

/** A schedule qualifies only when that same enabled schedule includes the volume and meets its objective. */
export function reviewVeleroVolumeRetentionFit(
  input: VeleroVolumeRetentionFitInput,
): VeleroVolumeRetentionFitReport {
  const coverage = reviewVeleroVolumeCoverage(input.volumeCoverage);
  const retention = reviewVeleroRetentionObjectives(input.retentionObjectives);
  const retentionBySchedule = new Map(
    retention.assessments.map((assessment) => [
      JSON.stringify([assessment.namespace, assessment.name]),
      assessment,
    ]),
  );
  const assessments = coverage.assessments.map((volume): VeleroVolumeRetentionFitAssessment => {
    const qualifyingSchedules: VeleroScheduleRef[] = [];
    const shortfallSchedules: VeleroScheduleRef[] = [];
    const unknownSchedules: VeleroScheduleRef[] = [];
    const reasons = new Set<string>();
    for (const schedule of volume.coveringSchedules) {
      const result = retentionBySchedule.get(refKey(schedule));
      if (result?.status === 'sufficient') qualifyingSchedules.push(schedule);
      else if (result?.status === 'shortfall') shortfallSchedules.push(schedule);
      else {
        unknownSchedules.push(schedule);
        reasons.add(result ? 'retention-unknown' : 'missing-retention-assessment');
      }
    }
    if (volume.status === 'unknown') {
      reasons.add('volume-coverage-unknown');
      for (const schedule of input.volumeCoverage.schedules) {
        const ref = {
          namespace: schedule.namespace,
          name: schedule.name,
          id: `${schedule.namespace}/${schedule.name}`,
        };
        if (
          schedule.selection.kind === 'unknown' ||
          schedule.volumeData.kind === 'unknown' ||
          schedule.state === 'unknown'
        ) {
          unknownSchedules.push(ref);
        }
      }
    }
    const uniqueUnknown = [...new Map(unknownSchedules.map((ref) => [refKey(ref), ref])).values()];
    const status = qualifyingSchedules.length
      ? 'meets-objective'
      : reasons.size || uniqueUnknown.length || volume.status === 'unknown'
        ? 'unknown'
        : shortfallSchedules.length
          ? 'shortfall'
          : 'uncovered';
    return {
      volume: volume.volume,
      status,
      qualifyingSchedules: qualifyingSchedules.sort((a, b) => cmp(a.id, b.id)),
      shortfallSchedules: shortfallSchedules.sort((a, b) => cmp(a.id, b.id)),
      unknownSchedules: uniqueUnknown.sort((a, b) => cmp(a.id, b.id)),
      uncertaintyReasons: [...reasons].sort(cmp),
      evidenceLevel: 'model_inferred',
    };
  });
  return {
    checkerVersion: VELERO_VOLUME_RETENTION_FIT_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    assessments,
    limitations: [
      'A qualifying declaration does not establish that a backup ran, contains the volume data, or can be restored.',
      'Unknown volume selection and unresolved retention remain unknown; no Velero defaults are inferred.',
      'This is an offline model_inferred configuration review. No cluster or backup was accessed and no restore was attempted.',
    ],
  };
}
