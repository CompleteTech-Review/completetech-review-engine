import { z } from 'zod';
import {
  normalizeRestoreDrillTimepoints,
  type RestoreDrillTimepointsInput,
  type RestoreDrillTimepointsObservation,
  type RestoreDrillTimepointsResult,
} from './restore-drill-timepoints.js';

const identifier = z.string().min(1).max(512).regex(/\S/u);
const identitySchema = z.strictObject({ drillId: identifier, attemptId: identifier });
const selectionSchema = z.strictObject({
  evidence: z.custom<RestoreDrillTimepointsInput>(),
  trustedDrillIds: z.array(identifier).max(2000),
  selectedAttempts: z.strictObject({
    rto: identitySchema.optional(),
    rpo: identitySchema.optional(),
  }),
  attempts: z
    .array(
      z.strictObject({
        drillId: identifier,
        attemptId: identifier,
        observation: z.custom<RestoreDrillTimepointsObservation>(),
      }),
    )
    .max(2000),
});

export interface RestoreTimepointAttemptIdentity {
  readonly drillId: string;
  readonly attemptId: string;
}
export interface RestoreTimepointAttemptInput {
  readonly drillId: string;
  readonly attemptId: string;
  readonly observation: RestoreDrillTimepointsObservation;
}
export interface RestoreTimepointAttemptSelectionInput {
  readonly evidence: RestoreDrillTimepointsInput;
  readonly trustedDrillIds: readonly string[];
  readonly selectedAttempts: {
    readonly rto?: RestoreTimepointAttemptIdentity;
    readonly rpo?: RestoreTimepointAttemptIdentity;
  };
  readonly attempts: readonly RestoreTimepointAttemptInput[];
}
export interface RestoreTimepointAttemptSelectionResult extends RestoreDrillTimepointsResult {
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

/** Selects trusted raw timestamp observations before the timepoint normalizer calculates durations. */
export function selectRestoreTimepointAttemptEvidence(
  input: RestoreTimepointAttemptSelectionInput,
): RestoreTimepointAttemptSelectionResult {
  const parsed = selectionSchema.parse(input);
  const trusted = new Set(parsed.trustedDrillIds);
  const attemptsByIdentity = new Map<string, RestoreTimepointAttemptInput[]>();
  for (const attempt of parsed.attempts) {
    const key = `${attempt.drillId}\0${attempt.attemptId}`;
    const records = attemptsByIdentity.get(key) ?? [];
    records.push(attempt);
    attemptsByIdentity.set(key, records);
  }

  const unresolved = new Set<'rto' | 'rpo'>();
  const selected = new Map<
    string,
    { observation: RestoreDrillTimepointsObservation; metrics: Set<'rto' | 'rpo'> }
  >();
  for (const objective of ['rto', 'rpo'] as const) {
    if (parsed.evidence.objective[objective] === undefined) continue;
    const identity = parsed.selectedAttempts[objective];
    if (!identity || !trusted.has(identity.drillId)) {
      unresolved.add(objective);
      continue;
    }
    const key = `${identity.drillId}\0${identity.attemptId}`;
    const records = attemptsByIdentity.get(key) ?? [];
    if (
      records.length === 0 ||
      records.some((item) => stable(item.observation) !== stable(records[0]!.observation))
    ) {
      unresolved.add(objective);
      continue;
    }
    const observation = records[0]!.observation;
    if (
      observation.drillId !== identity.drillId ||
      observation.installationId !== parsed.evidence.scope.installationId ||
      observation.repositoryId !== parsed.evidence.scope.repositoryId ||
      observation.headSha !== parsed.evidence.scope.headSha ||
      observation.headSha !== parsed.evidence.finding.headSha ||
      observation.recoveryTarget !== parsed.evidence.recoveryTarget ||
      observation.fingerprint !== parsed.evidence.finding.fingerprint
    ) {
      unresolved.add(objective);
      continue;
    }
    const existing = selected.get(key);
    if (existing) existing.metrics.add(objective);
    else selected.set(key, { observation, metrics: new Set([objective]) });
  }

  const drills = [...selected.values()].map(({ observation, metrics }) => ({
    ...observation,
    ...(metrics.has('rto') ? {} : { startedAt: null, serviceRestoredAt: null }),
    ...(metrics.has('rpo') ? {} : { latestRecoveredDataAt: null, recoveryReferenceAt: null }),
  }));
  const result = normalizeRestoreDrillTimepoints({
    ...parsed.evidence,
    complete: parsed.evidence.complete && unresolved.size === 0,
    drills,
  });
  return { ...result, unresolvedObjectives: [...unresolved] };
}
