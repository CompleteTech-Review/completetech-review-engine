import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import {
  evaluateRecoveryGuardEvidence,
  recoveryGuardCiEvidenceText,
} from './recovery-guard-evidence.js';

const nonEmptyText = z.string().min(1).max(512).regex(/\S/u);
const shaSchema = z.string().regex(/^[0-9a-f]{40}$/);

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: shaSchema,
});

const durationUnitSchema = z.enum(['ms', 's']);

const durationSchema = z.strictObject({
  value: z.number().int().nonnegative().safe(),
  unit: durationUnitSchema,
});

const restoreObjectiveSchema = z
  .strictObject({
    rto: durationSchema.optional(),
    rpo: durationSchema.optional(),
  })
  .refine((value) => value.rto !== undefined || value.rpo !== undefined, {
    message: 'At least one supplied restore objective (rto or rpo) is required',
  });

const drillStatusSchema = z.enum(['completed', 'incomplete', 'failed', 'aborted', 'running']);
const evidenceSourceSchema = z.enum(['test', 'runtime']);

const measurementSchema = scopeSchema.extend({
  recoveryTarget: nonEmptyText,
  fingerprint: nonEmptyText,
  tier: z.union([z.literal(1), z.literal(2)]),
  drillStatus: drillStatusSchema,
  source: evidenceSourceSchema,
  attestedSource: evidenceSourceSchema.nullable(),
  elapsedRestoreTime: durationSchema.nullable().optional(),
  dataLossDuration: durationSchema.nullable().optional(),
});

const findingSchema = z.strictObject({
  fingerprint: nonEmptyText,
  headSha: shaSchema,
  evidenceLevel: EvidenceLevelSchema,
});

const inputSchema = z.strictObject({
  scope: scopeSchema,
  reviewScope: scopeSchema.optional(),
  complete: z.boolean(),
  recoveryTarget: nonEmptyText,
  finding: findingSchema,
  objective: restoreObjectiveSchema,
  measurements: z.array(measurementSchema).max(2000),
});

export type RestoreDuration = z.input<typeof durationSchema>;
export type RestoreObjective = z.input<typeof restoreObjectiveSchema>;
export type RestoreObjectiveMeasurement = z.input<typeof measurementSchema>;
export type RestoreObjectiveEvidenceInput = z.input<typeof inputSchema>;
export type ObjectiveComparison = 'met' | 'exceeded' | 'unavailable';

export interface RestoreObjectiveEvaluation {
  readonly recoveryTarget: string;
  readonly fingerprint: string;
  readonly drillStatus: z.infer<typeof drillStatusSchema>;
  readonly targetMatches: boolean;
  readonly fingerprintMatches: boolean;
  readonly sourceAttested: boolean;
  readonly rto: ObjectiveComparison;
  readonly rpo: ObjectiveComparison;
  readonly reproduced: boolean;
}

export interface RestoreObjectiveEvidenceResult {
  readonly evidenceLevel: z.infer<typeof EvidenceLevelSchema>;
  readonly ciEvidence: 'available' | 'none' | 'unknown';
  readonly text: string;
  readonly evaluations: readonly RestoreObjectiveEvaluation[];
}

function toSafeMilliseconds(duration: RestoreDuration): number {
  const ms = duration.unit === 's' ? duration.value * 1000 : duration.value;
  if (!Number.isSafeInteger(ms)) {
    throw new Error('Restore duration exceeds safe integer milliseconds');
  }
  return ms;
}

function compareObjective(
  measured: RestoreDuration | null | undefined,
  objective: RestoreDuration | undefined,
): ObjectiveComparison {
  if (measured === null || measured === undefined || objective === undefined) {
    return 'unavailable';
  }
  return toSafeMilliseconds(measured) > toSafeMilliseconds(objective) ? 'exceeded' : 'met';
}

/**
 * Offline normalizer that turns verified synthetic restore drill measurements
 * into a RecoveryGuard CI snapshot for `evaluateRecoveryGuardEvidence`.
 *
 * The caller must supply the independently bound recovery target, finding
 * fingerprint, current review scope and restore objective thresholds. This
 * module does not choose thresholds, perform restores, authenticate reports,
 * or modify the shared PipelineGuard evaluator.
 */
export function normalizeRestoreObjectiveEvidence(
  input: RestoreObjectiveEvidenceInput,
): RestoreObjectiveEvidenceResult {
  const parsed = inputSchema.parse(input);
  const { scope, complete, recoveryTarget, finding, objective, measurements } = parsed;
  const reviewScope = parsed.reviewScope ?? scope;

  if (objective.rto !== undefined) {
    toSafeMilliseconds(objective.rto);
  }
  if (objective.rpo !== undefined) {
    toSafeMilliseconds(objective.rpo);
  }

  const evaluations: RestoreObjectiveEvaluation[] = [];
  const normalizedEvidence = measurements.map((measurement) => {
    const rto = compareObjective(measurement.elapsedRestoreTime, objective.rto);
    const rpo = compareObjective(measurement.dataLossDuration, objective.rpo);
    const targetMatches = measurement.recoveryTarget === recoveryTarget;
    const fingerprintMatches = measurement.fingerprint === finding.fingerprint;
    const sourceAttested =
      measurement.attestedSource !== null && measurement.attestedSource === measurement.source;
    const objectiveExceeded = rto === 'exceeded' || rpo === 'exceeded';
    const reproduced =
      measurement.drillStatus === 'completed' &&
      targetMatches &&
      fingerprintMatches &&
      sourceAttested &&
      objectiveExceeded;

    evaluations.push({
      recoveryTarget: measurement.recoveryTarget,
      fingerprint: measurement.fingerprint,
      drillStatus: measurement.drillStatus,
      targetMatches,
      fingerprintMatches,
      sourceAttested,
      rto,
      rpo,
      reproduced,
    });

    const normalizedSource: 'test' | 'runtime' =
      measurement.source === 'runtime' && measurement.attestedSource === 'runtime'
        ? 'runtime'
        : 'test';

    return {
      installationId: measurement.installationId,
      repositoryId: measurement.repositoryId,
      headSha: measurement.headSha,
      fingerprint: measurement.fingerprint,
      tier: measurement.tier,
      source: normalizedSource,
      reproduced,
    };
  });

  const projection = evaluateRecoveryGuardEvidence(
    { scope, complete, evidence: normalizedEvidence },
    finding,
    reviewScope,
  );

  return {
    evidenceLevel: projection.evidenceLevel,
    ciEvidence: projection.ciEvidence,
    text: recoveryGuardCiEvidenceText(projection.ciEvidence),
    evaluations,
  };
}
