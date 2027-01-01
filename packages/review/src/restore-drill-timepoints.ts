import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import {
  evaluateRecoveryGuardEvidence,
  recoveryGuardCiEvidenceText,
} from './recovery-guard-evidence.js';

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
  objective: objectiveSchema,
  drills: z.array(drillSchema).max(2000),
});

export type RestoreDrillDuration = z.input<typeof durationSchema>;
export type RestoreDrillTimepointsObservation = z.input<typeof drillSchema>;
export type RestoreDrillTimepointsInput = z.input<typeof inputSchema>;
export type RestoreDrillObjectiveComparison = 'met' | 'exceeded' | 'unavailable';

export interface RestoreDrillTimepointsEvaluation {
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
  readonly rto: RestoreDrillObjectiveComparison;
  readonly rpo: RestoreDrillObjectiveComparison;
  readonly reproduced: boolean;
}

export interface RestoreDrillTimepointsResult {
  readonly evidenceLevel: z.infer<typeof EvidenceLevelSchema>;
  readonly ciEvidence: 'available' | 'none' | 'unknown';
  readonly text: string;
  readonly evaluations: readonly RestoreDrillTimepointsEvaluation[];
}

function toSafeMilliseconds(duration: RestoreDrillDuration): number {
  const milliseconds = duration.unit === 's' ? duration.value * 1000 : duration.value;
  if (!Number.isSafeInteger(milliseconds)) {
    throw new Error('Restore duration exceeds safe integer milliseconds');
  }
  return milliseconds;
}

function elapsedMilliseconds(
  start: string | null | undefined,
  end: string | null | undefined,
): number | null {
  if (start === null || start === undefined || end === null || end === undefined) return null;
  const startMs = parseMillisecondTimepoint(start);
  const endMs = parseMillisecondTimepoint(end);
  if (startMs === null || endMs === null) return null;
  const elapsed = endMs - startMs;
  return Number.isSafeInteger(elapsed) && elapsed >= 0 ? elapsed : null;
}

function parseMillisecondTimepoint(timestamp: string): number | null {
  const fractionalSeconds = timestamp.match(/\.(\d+)(?=Z$|[+-]\d{2}:\d{2}$)/u)?.[1];
  if (
    fractionalSeconds !== undefined &&
    fractionalSeconds.length > 3 &&
    /[1-9]/u.test(fractionalSeconds.slice(3))
  ) {
    return null;
  }

  const milliseconds = Date.parse(timestamp);
  return Number.isSafeInteger(milliseconds) ? milliseconds : null;
}

function compareObjective(
  measuredMs: number | null,
  objective: RestoreDrillDuration | undefined,
): RestoreDrillObjectiveComparison {
  if (measuredMs === null || objective === undefined) return 'unavailable';
  return measuredMs > toSafeMilliseconds(objective) ? 'exceeded' : 'met';
}

/**
 * Derives RecoveryGuard restore measurements from caller supplied timestamps.
 * The caller remains responsible for authenticating the source and the
 * independent isolation attestation; this function checks their explicit
 * bindings and projects only matching completed observations.
 */
export function normalizeRestoreDrillTimepoints(
  input: RestoreDrillTimepointsInput,
): RestoreDrillTimepointsResult {
  const parsed = inputSchema.parse(input);
  const { scope, complete, recoveryTarget, finding, objective, drills } = parsed;
  const reviewScope = parsed.reviewScope ?? scope;

  if (objective.rto !== undefined) toSafeMilliseconds(objective.rto);
  if (objective.rpo !== undefined) toSafeMilliseconds(objective.rpo);

  const evaluations: RestoreDrillTimepointsEvaluation[] = [];
  const evidence = drills.map((drill) => {
    const elapsedRestoreTimeMs = elapsedMilliseconds(drill.startedAt, drill.serviceRestoredAt);
    const dataLossDurationMs = elapsedMilliseconds(
      drill.latestRecoveredDataAt,
      drill.recoveryReferenceAt,
    );
    const rto = compareObjective(elapsedRestoreTimeMs, objective.rto);
    const rpo = compareObjective(dataLossDurationMs, objective.rpo);
    const targetMatches = drill.recoveryTarget === recoveryTarget;
    const fingerprintMatches = drill.fingerprint === finding.fingerprint;
    const headMatches = drill.headSha === scope.headSha && finding.headSha === scope.headSha;
    const attestation = drill.isolationAttestation;
    const isolationAttested =
      attestation !== null &&
      attestation.verified &&
      attestation.drillId === drill.drillId &&
      attestation.recoveryTarget === drill.recoveryTarget &&
      attestation.fingerprint === drill.fingerprint &&
      attestation.headSha === drill.headSha;
    const reproduced =
      drill.status === 'completed' &&
      targetMatches &&
      fingerprintMatches &&
      headMatches &&
      isolationAttested &&
      (rto === 'exceeded' || rpo === 'exceeded');

    evaluations.push({
      drillId: drill.drillId,
      recoveryTarget: drill.recoveryTarget,
      fingerprint: drill.fingerprint,
      status: drill.status,
      targetMatches,
      fingerprintMatches,
      headMatches,
      isolationAttested,
      elapsedRestoreTimeMs,
      dataLossDurationMs,
      rto,
      rpo,
      reproduced,
    });

    return {
      installationId: drill.installationId,
      repositoryId: drill.repositoryId,
      headSha: drill.headSha,
      fingerprint: drill.fingerprint,
      tier: drill.tier,
      source: drill.source,
      reproduced,
    };
  });

  const projection = evaluateRecoveryGuardEvidence(
    { scope, complete, evidence },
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
