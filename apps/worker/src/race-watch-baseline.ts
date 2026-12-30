import { RaceWatchFindingSchema, type Finding } from '@ctr/core';
import {
  assessRaceWatchEvidence,
  type RaceWatchLevel,
  type RaceWatchObservation,
} from '@ctr/evidence';
import type { AnnotationScope } from '@ctr/evidence';

export interface RaceWatchBaselineBinding {
  readonly headSha: string;
  readonly fingerprint: string;
}

export interface RaceWatchBaselineSnapshot {
  readonly complete: boolean;
  readonly items: readonly RaceWatchObservation[];
}

export interface RaceWatchBaselineResult {
  /** The normalized recorded model output, retaining its model evidence level. */
  readonly finding: Finding;
  /** Trusted observation assessment, which may establish a stronger level independently. */
  readonly assessment: {
    readonly evidenceLevel: RaceWatchLevel;
    readonly card: string;
    readonly summary: string;
  };
}

/**
 * Parse recorded specialist output, bind trusted finding identity, and assess it
 * against the caller's already authorized observation snapshot. This function does
 * not fetch observations or treat absent evidence as proof that a detector ran.
 */
export function assessRecordedRaceWatchFinding(
  recordedOutput: unknown,
  binding: RaceWatchBaselineBinding,
  scope: AnnotationScope,
  snapshot: RaceWatchBaselineSnapshot,
): RaceWatchBaselineResult {
  const parsed = RaceWatchFindingSchema.parse(recordedOutput);
  if (parsed.headSha !== binding.headSha || scope.headSha !== binding.headSha) {
    throw new TypeError('RaceWatch finding head does not match the trusted reviewed head');
  }

  const finding: Finding = {
    ...parsed,
    fingerprint: binding.fingerprint,
    headSha: binding.headSha,
    evidenceLevel: 'model_inferred',
  };
  const assessment = assessRaceWatchEvidence(
    scope,
    {
      fingerprint: binding.fingerprint,
      headSha: binding.headSha,
      evidenceLevel: 'model_inferred',
    },
    snapshot,
  );
  return Object.freeze({ finding: Object.freeze(finding), assessment });
}
