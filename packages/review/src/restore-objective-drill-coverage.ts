import { EVIDENCE_RANK, EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import {
  normalizeRestoreObjectiveEvidence,
  type RestoreObjectiveEvaluation,
} from './restore-objective-evidence.js';
import { recoveryGuardCiEvidenceText } from './recovery-guard-evidence.js';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
});
const nonEmptyText = z.string().min(1).max(512).regex(/\S/u);
const durationSchema = z.strictObject({
  value: z.number().int().nonnegative().safe(),
  unit: z.enum(['ms', 's']),
});
const objectiveSchema = z
  .strictObject({ rto: durationSchema.optional(), rpo: durationSchema.optional() })
  .refine((value) => value.rto !== undefined || value.rpo !== undefined);
const measurementSchema = scopeSchema.extend({
  recoveryTarget: nonEmptyText,
  fingerprint: nonEmptyText,
  tier: z.union([z.literal(1), z.literal(2)]),
  drillStatus: z.enum(['completed', 'incomplete', 'failed', 'aborted', 'running']),
  source: z.enum(['test', 'runtime']),
  attestedSource: z.enum(['test', 'runtime']).nullable(),
  elapsedRestoreTime: durationSchema.nullable().optional(),
  dataLossDuration: durationSchema.nullable().optional(),
});
const targetSchema = z.strictObject({
  recoveryTarget: nonEmptyText,
  fingerprint: nonEmptyText,
  evidenceLevel: EvidenceLevelSchema,
  objective: objectiveSchema,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  reviewScope: scopeSchema.optional(),
  complete: z.boolean(),
  targets: z.array(targetSchema).min(1).max(2000),
  measurements: z.array(measurementSchema).max(2000),
});

export interface RestoreObjectiveTargetCoverage {
  readonly recoveryTarget: string;
  readonly fingerprint: string;
  readonly evidenceLevel: z.infer<typeof EvidenceLevelSchema>;
  readonly ciEvidence: 'available' | 'none' | 'unknown';
  readonly evaluations: readonly RestoreObjectiveEvaluation[];
}

export interface RestoreObjectiveDrillCoverageResult {
  readonly evidenceLevel: z.infer<typeof EvidenceLevelSchema>;
  readonly ciEvidence: 'available' | 'none' | 'unknown';
  readonly text: string;
  readonly targets: readonly RestoreObjectiveTargetCoverage[];
}

/** Evaluates a caller supplied recovery target roster without sharing evidence across targets. */
export function evaluateRestoreObjectiveDrillCoverage(
  input: z.input<typeof inputSchema>,
): RestoreObjectiveDrillCoverageResult {
  const parsed = inputSchema.parse(input);
  const targetNames = new Set<string>();
  for (const target of parsed.targets) {
    if (targetNames.has(target.recoveryTarget)) {
      throw new Error(`Duplicate recovery target definition: ${target.recoveryTarget}`);
    }
    targetNames.add(target.recoveryTarget);
  }
  for (const measurement of parsed.measurements) {
    if (!targetNames.has(measurement.recoveryTarget)) {
      throw new Error(
        `Measurement references an unrostered recovery target: ${measurement.recoveryTarget}`,
      );
    }
    if (
      measurement.installationId !== parsed.scope.installationId ||
      measurement.repositoryId !== parsed.scope.repositoryId ||
      measurement.headSha !== parsed.scope.headSha
    ) {
      throw new Error('CI evidence scope mismatch');
    }
  }

  const targets = parsed.targets.map((target) => {
    const result = normalizeRestoreObjectiveEvidence({
      scope: parsed.scope,
      ...(parsed.reviewScope === undefined ? {} : { reviewScope: parsed.reviewScope }),
      complete: parsed.complete,
      recoveryTarget: target.recoveryTarget,
      finding: {
        fingerprint: target.fingerprint,
        headSha: parsed.scope.headSha,
        evidenceLevel: target.evidenceLevel,
      },
      objective: target.objective,
      measurements: parsed.measurements.filter(
        (measurement) => measurement.recoveryTarget === target.recoveryTarget,
      ),
    });
    return {
      recoveryTarget: target.recoveryTarget,
      fingerprint: target.fingerprint,
      evidenceLevel: result.evidenceLevel,
      ciEvidence: result.ciEvidence,
      evaluations: result.evaluations,
    };
  });

  const evidenceLevel = targets.reduce(
    (strongest, target) =>
      EVIDENCE_RANK[target.evidenceLevel] > EVIDENCE_RANK[strongest]
        ? target.evidenceLevel
        : strongest,
    'model_inferred' as z.infer<typeof EvidenceLevelSchema>,
  );
  const ciEvidence = !parsed.complete
    ? 'unknown'
    : parsed.measurements.length > 0
      ? 'available'
      : 'none';

  return {
    evidenceLevel,
    ciEvidence,
    text: recoveryGuardCiEvidenceText(ciEvidence),
    targets,
  };
}
