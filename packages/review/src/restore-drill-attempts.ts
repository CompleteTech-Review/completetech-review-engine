import { z } from 'zod';
import {
  normalizeRestoreObjectiveEvidence,
  type RestoreObjectiveEvidenceInput,
  type RestoreObjectiveEvidenceResult,
  type RestoreObjectiveMeasurement,
} from './restore-objective-evidence.js';

const identifier = z.string().min(1).max(256).regex(/\S/u);
const attemptIdentitySchema = z.strictObject({ drillId: identifier, attemptId: identifier });

const attemptMeasurementSchema = z.custom<RestoreObjectiveMeasurement>();
const selectionInputSchema = z.strictObject({
  evidence: z.custom<RestoreObjectiveEvidenceInput>(),
  authorizedDrillIds: z.array(identifier).max(2000),
  selectedAttempts: z.strictObject({
    rto: attemptIdentitySchema.optional(),
    rpo: attemptIdentitySchema.optional(),
  }),
  attempts: z
    .array(
      z.strictObject({
        drillId: identifier,
        attemptId: identifier,
        measurement: attemptMeasurementSchema,
      }),
    )
    .max(2000),
});

export type RestoreDrillAttemptIdentity = z.infer<typeof attemptIdentitySchema>;
export interface RestoreDrillAttemptInput {
  readonly drillId: string;
  readonly attemptId: string;
  readonly measurement: RestoreObjectiveMeasurement;
}
export interface RestoreDrillAttemptSelectionInput {
  readonly evidence: RestoreObjectiveEvidenceInput;
  readonly authorizedDrillIds: readonly string[];
  readonly selectedAttempts: {
    readonly rto?: RestoreDrillAttemptIdentity;
    readonly rpo?: RestoreDrillAttemptIdentity;
  };
  readonly attempts: readonly RestoreDrillAttemptInput[];
}
export interface RestoreDrillAttemptSelectionResult extends RestoreObjectiveEvidenceResult {
  readonly unresolvedObjectives: readonly ('rto' | 'rpo')[];
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Selects caller-authorized drill attempts before normalizing objective evidence. */
export function selectRestoreDrillAttemptEvidence(
  input: RestoreDrillAttemptSelectionInput,
): RestoreDrillAttemptSelectionResult {
  const parsed = selectionInputSchema.parse(input);
  const authorized = new Set(parsed.authorizedDrillIds);
  const attemptMap = new Map<string, Map<string, RestoreDrillAttemptInput[]>>();
  for (const attempt of parsed.attempts) {
    let byAttempt = attemptMap.get(attempt.drillId);
    if (!byAttempt) {
      byAttempt = new Map<string, RestoreDrillAttemptInput[]>();
      attemptMap.set(attempt.drillId, byAttempt);
    }
    const entries = byAttempt.get(attempt.attemptId) ?? [];
    entries.push(attempt);
    byAttempt.set(attempt.attemptId, entries);
  }

  const unresolved = new Set<'rto' | 'rpo'>();
  const projected: RestoreObjectiveEvidenceInput['measurements'][number][] = [];
  for (const objective of ['rto', 'rpo'] as const) {
    if (parsed.evidence.objective[objective] === undefined) continue;
    const selected = parsed.selectedAttempts[objective];
    if (!selected || !authorized.has(selected.drillId)) {
      unresolved.add(objective);
      continue;
    }
    const matches = attemptMap.get(selected.drillId)?.get(selected.attemptId) ?? [];
    if (matches.length === 0 || matches.some((item) => stable(item) !== stable(matches[0]))) {
      unresolved.add(objective);
      continue;
    }
    const measurement = matches[0]!.measurement;
    if (
      measurement.installationId !== parsed.evidence.scope.installationId ||
      measurement.repositoryId !== parsed.evidence.scope.repositoryId ||
      measurement.headSha !== parsed.evidence.scope.headSha ||
      measurement.headSha !== parsed.evidence.finding.headSha
    ) {
      unresolved.add(objective);
      continue;
    }
    projected.push({
      ...measurement,
      elapsedRestoreTime: objective === 'rto' ? measurement.elapsedRestoreTime : null,
      dataLossDuration: objective === 'rpo' ? measurement.dataLossDuration : null,
    });
  }

  const result = normalizeRestoreObjectiveEvidence({
    ...parsed.evidence,
    complete: parsed.evidence.complete && unresolved.size === 0,
    measurements: projected,
  });
  return { ...result, unresolvedObjectives: [...unresolved] };
}
