import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import {
  normalizeRestoreDrillTimepoints,
  type RestoreDrillDuration,
  type RestoreDrillObjectiveComparison,
  type RestoreDrillTimepointsEvaluation,
  type RestoreDrillTimepointsInput,
} from './restore-drill-timepoints.js';

const textSchema = z.string().min(1).max(512).regex(/\S/u);
const shaSchema = z.string().regex(/^[0-9a-f]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: shaSchema,
});
const timestampSchema = z.iso.datetime({ offset: true });
const durationSchema = z.strictObject({
  value: z.number().int().nonnegative().safe(),
  unit: z.enum(['ms', 's']),
});
const objectiveSchema = z
  .strictObject({ rto: durationSchema.optional(), rpo: durationSchema.optional() })
  .refine((value) => value.rto !== undefined || value.rpo !== undefined, {
    message: 'At least one restore objective (rto or rpo) is required',
  });
const attestationSchema = z.strictObject({
  verified: z.boolean(),
  drillId: textSchema,
  recoveryTarget: textSchema,
  fingerprint: textSchema,
  headSha: shaSchema,
});
const drillSchema = scopeSchema.extend({
  drillId: textSchema,
  recoveryTarget: textSchema,
  fingerprint: textSchema,
  tier: z.union([z.literal(1), z.literal(2)]),
  status: z.enum(['completed', 'incomplete', 'failed', 'aborted', 'running']),
  source: z.enum(['test', 'runtime']),
  startedAt: timestampSchema.nullable().optional(),
  serviceRestoredAt: timestampSchema.nullable().optional(),
  recoveryReferenceAt: timestampSchema.nullable().optional(),
  latestRecoveredDataAt: timestampSchema.nullable().optional(),
  isolationAttestation: attestationSchema.nullable(),
});
const findingSchema = z.strictObject({
  fingerprint: textSchema,
  headSha: shaSchema,
  evidenceLevel: EvidenceLevelSchema,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  reviewScope: scopeSchema.optional(),
  complete: z.boolean(),
  recoveryTarget: textSchema,
  finding: findingSchema,
  baselineObjective: objectiveSchema,
  proposedObjective: objectiveSchema,
  drills: z.array(drillSchema).max(2000),
});

export type RestoreObjectiveRevisionReplayInput = z.input<typeof inputSchema>;
export type RestoreObjectiveMetricChangeStatus =
  'unchanged' | 'changed' | 'added' | 'removed' | 'unavailable';

export interface RestoreObjectiveMetricReplay {
  readonly status: RestoreObjectiveMetricChangeStatus;
  readonly baseline: RestoreDrillObjectiveComparison;
  readonly proposed: RestoreDrillObjectiveComparison;
  readonly baselineMs: number | null;
  readonly proposedMs: number | null;
  readonly changedDueToObjective: boolean;
}

export interface RestoreObjectiveRevisionDrillReplay {
  readonly drillId: string;
  readonly recoveryTarget: string;
  readonly fingerprint: string;
  readonly status: z.infer<typeof drillSchema>['status'];
  readonly targetMatches: boolean;
  readonly fingerprintMatches: boolean;
  readonly headMatches: boolean;
  readonly isolationAttested: boolean;
  readonly elapsedRestoreTimeMs: number | null;
  readonly dataLossDurationMs: number | null;
  readonly rto: RestoreObjectiveMetricReplay;
  readonly rpo: RestoreObjectiveMetricReplay;
  readonly baselineReproduced: boolean;
  readonly hypotheticalProposedReproduced: boolean;
}

export interface RestoreObjectiveEvidenceOutcome {
  readonly evidenceLevel: z.infer<typeof EvidenceLevelSchema>;
  readonly ciEvidence: 'available' | 'none' | 'unknown';
  readonly text: string;
}

export interface RestoreObjectiveRevisionSnapshot {
  readonly recoveryTarget: string;
  readonly fingerprint: string;
  readonly headSha: string;
  readonly complete: boolean;
}

export interface RestoreObjectiveRevisionReplaySummary {
  readonly drillCount: number;
  readonly changedDrillIds: readonly string[];
  readonly changed: number;
  readonly unchanged: number;
  readonly added: number;
  readonly removed: number;
  readonly unavailable: number;
}

export interface RestoreObjectiveRevisionReplayResult {
  readonly snapshot: RestoreObjectiveRevisionSnapshot;
  readonly originalEvidence: RestoreObjectiveEvidenceOutcome;
  readonly evidenceLevel: z.infer<typeof EvidenceLevelSchema>;
  readonly ciEvidence: 'available' | 'none' | 'unknown';
  readonly text: string;
  readonly hypotheticalProposed: RestoreObjectiveEvidenceOutcome;
  readonly evaluations: readonly RestoreObjectiveRevisionDrillReplay[];
  readonly summary: RestoreObjectiveRevisionReplaySummary;
}

function toSafeMilliseconds(duration: RestoreDrillDuration | undefined): number | null {
  if (duration === undefined) return null;
  const milliseconds = duration.unit === 's' ? duration.value * 1000 : duration.value;
  if (!Number.isSafeInteger(milliseconds)) {
    throw new Error('Restore duration exceeds safe integer milliseconds');
  }
  return milliseconds;
}

function freezeObjective(
  objective: z.infer<typeof objectiveSchema>,
): RestoreDrillTimepointsInput['objective'] {
  const frozen: { rto?: RestoreDrillDuration; rpo?: RestoreDrillDuration } = {};
  if (objective.rto !== undefined) {
    frozen.rto = Object.freeze({ value: objective.rto.value, unit: objective.rto.unit });
  }
  if (objective.rpo !== undefined) {
    frozen.rpo = Object.freeze({ value: objective.rpo.value, unit: objective.rpo.unit });
  }
  return Object.freeze(frozen);
}

function compareMetric(
  baselineDefined: boolean,
  proposedDefined: boolean,
  baselineVerdict: RestoreDrillObjectiveComparison,
  proposedVerdict: RestoreDrillObjectiveComparison,
  baselineMs: number | null,
  proposedMs: number | null,
): RestoreObjectiveMetricReplay {
  let status: RestoreObjectiveMetricChangeStatus;
  let changedDueToObjective = false;

  if (!baselineDefined && proposedDefined) {
    status = 'added';
  } else if (baselineDefined && !proposedDefined) {
    status = 'removed';
  } else if (!baselineDefined && !proposedDefined) {
    status = 'unavailable';
  } else if (baselineVerdict === 'unavailable' || proposedVerdict === 'unavailable') {
    status = 'unavailable';
  } else if (baselineVerdict === proposedVerdict) {
    status = 'unchanged';
  } else {
    status = 'changed';
    changedDueToObjective = true;
  }

  return Object.freeze({
    status,
    baseline: baselineVerdict,
    proposed: proposedVerdict,
    baselineMs,
    proposedMs,
    changedDueToObjective,
  });
}

function buildDrillReplay(
  baselineEval: RestoreDrillTimepointsEvaluation,
  proposedEval: RestoreDrillTimepointsEvaluation,
  baselineRtoMs: number | null,
  proposedRtoMs: number | null,
  baselineRpoMs: number | null,
  proposedRpoMs: number | null,
): RestoreObjectiveRevisionDrillReplay {
  const rto = compareMetric(
    baselineRtoMs !== null,
    proposedRtoMs !== null,
    baselineEval.rto,
    proposedEval.rto,
    baselineRtoMs,
    proposedRtoMs,
  );
  const rpo = compareMetric(
    baselineRpoMs !== null,
    proposedRpoMs !== null,
    baselineEval.rpo,
    proposedEval.rpo,
    baselineRpoMs,
    proposedRpoMs,
  );

  return Object.freeze({
    drillId: baselineEval.drillId,
    recoveryTarget: baselineEval.recoveryTarget,
    fingerprint: baselineEval.fingerprint,
    status: baselineEval.status,
    targetMatches: baselineEval.targetMatches,
    fingerprintMatches: baselineEval.fingerprintMatches,
    headMatches: baselineEval.headMatches,
    isolationAttested: baselineEval.isolationAttested,
    elapsedRestoreTimeMs: baselineEval.elapsedRestoreTimeMs,
    dataLossDurationMs: baselineEval.dataLossDurationMs,
    rto,
    rpo,
    baselineReproduced: baselineEval.reproduced,
    hypotheticalProposedReproduced: proposedEval.reproduced,
  });
}

/**
 * Replays one immutable snapshot of isolated restore drill observations under
 * two explicitly supplied objective revisions. Reuses
 * `normalizeRestoreDrillTimepoints` for each revision while retaining the
 * baseline evidence outcome and keeping hypothetical proposed verdicts out of
 * finding promotion.
 *
 * Offline and internal only: performs no restore operations, selects no
 * business objectives, and writes no configuration.
 */
export function replayRestoreObjectiveRevision(
  input: RestoreObjectiveRevisionReplayInput,
): RestoreObjectiveRevisionReplayResult {
  const parsed = inputSchema.parse(input);

  const scope = Object.freeze({ ...parsed.scope });
  const reviewScope = parsed.reviewScope ? Object.freeze({ ...parsed.reviewScope }) : undefined;
  const finding = Object.freeze({ ...parsed.finding });
  const drills = Object.freeze(
    parsed.drills.map((drill) =>
      Object.freeze({
        ...drill,
        isolationAttestation:
          drill.isolationAttestation === null
            ? null
            : Object.freeze({ ...drill.isolationAttestation }),
      }),
    ),
  );

  const baseInput = Object.freeze({
    scope,
    ...(reviewScope ? { reviewScope } : {}),
    complete: parsed.complete,
    recoveryTarget: parsed.recoveryTarget,
    finding,
    drills: drills as RestoreDrillTimepointsInput['drills'],
  });

  const baselineObjective = freezeObjective(parsed.baselineObjective);
  const proposedObjective = freezeObjective(parsed.proposedObjective);

  const baselineRtoMs = toSafeMilliseconds(baselineObjective.rto);
  const proposedRtoMs = toSafeMilliseconds(proposedObjective.rto);
  const baselineRpoMs = toSafeMilliseconds(baselineObjective.rpo);
  const proposedRpoMs = toSafeMilliseconds(proposedObjective.rpo);

  const baselineResult = normalizeRestoreDrillTimepoints({
    ...baseInput,
    objective: baselineObjective,
  });
  const proposedResult = normalizeRestoreDrillTimepoints({
    ...baseInput,
    objective: proposedObjective,
  });

  const counts = {
    changed: 0,
    unchanged: 0,
    added: 0,
    removed: 0,
    unavailable: 0,
  };
  const changedDrillIds: string[] = [];

  const evaluations = baselineResult.evaluations.map((baselineEval, index) => {
    const proposedEval = proposedResult.evaluations[index];
    if (proposedEval === undefined || proposedEval.drillId !== baselineEval.drillId) {
      throw new Error('Restore objective replay drill snapshot mismatch');
    }

    const replay = buildDrillReplay(
      baselineEval,
      proposedEval,
      baselineRtoMs,
      proposedRtoMs,
      baselineRpoMs,
      proposedRpoMs,
    );

    counts[replay.rto.status] += 1;
    counts[replay.rpo.status] += 1;
    if (replay.rto.changedDueToObjective || replay.rpo.changedDueToObjective) {
      changedDrillIds.push(replay.drillId);
    }

    return replay;
  });

  const snapshot = Object.freeze({
    recoveryTarget: parsed.recoveryTarget,
    fingerprint: finding.fingerprint,
    headSha: scope.headSha,
    complete: parsed.complete,
  });

  const originalEvidence = Object.freeze({
    evidenceLevel: baselineResult.evidenceLevel,
    ciEvidence: baselineResult.ciEvidence,
    text: baselineResult.text,
  });

  const hypotheticalProposed = Object.freeze({
    evidenceLevel: proposedResult.evidenceLevel,
    ciEvidence: proposedResult.ciEvidence,
    text: proposedResult.text,
  });

  return Object.freeze({
    snapshot,
    originalEvidence,
    evidenceLevel: originalEvidence.evidenceLevel,
    ciEvidence: originalEvidence.ciEvidence,
    text: originalEvidence.text,
    hypotheticalProposed,
    evaluations: Object.freeze(evaluations),
    summary: Object.freeze({
      drillCount: evaluations.length,
      changedDrillIds: Object.freeze(changedDrillIds),
      ...counts,
    }),
  });
}
