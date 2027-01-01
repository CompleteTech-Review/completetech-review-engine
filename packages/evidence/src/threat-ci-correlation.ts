import { projectThreatCiAvailability } from './threat-ci-availability.js';
import type { AlertIngestionResult, AlertScope } from './head-scanning-alerts.js';
import { NormalizationError } from './sarif.js';

export type ThreatEvidenceLevel =
  'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
export interface ThreatFinding {
  readonly id: string;
  readonly headSha: string;
  readonly evidenceLevel: ThreatEvidenceLevel;
}
export interface ThreatAlertIdentity {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly toolId: string;
  readonly alertNumber: number;
}
export interface ThreatOutcomeAssociation {
  /** Independently verified by the trusted caller, not inferred from alert text/location. */
  readonly findingId: string;
  readonly alert: ThreatAlertIdentity;
  readonly outcome: 'test_reproduced' | 'runtime_verified' | 'not_reproduced' | 'not_verified';
  readonly verified: boolean;
}
export interface ThreatCiCorrelationInput<T extends ThreatFinding = ThreatFinding> {
  readonly scope: AlertScope;
  /** Authorized, complete or incomplete head-alert snapshot. */
  readonly snapshot: AlertIngestionResult;
  readonly findings: readonly T[];
  readonly associations: readonly ThreatOutcomeAssociation[];
}
export interface ThreatCiProjectedFinding<T extends ThreatFinding = ThreatFinding> {
  readonly finding: T;
  readonly correlation: 'matched' | 'unmatched' | 'unknown' | 'absent';
  readonly promoted: boolean;
}
export interface ThreatCiCorrelationProjection<T extends ThreatFinding = ThreatFinding> {
  readonly availability: 'confirmed_absence' | 'available' | 'unknown';
  readonly findings: readonly ThreatCiProjectedFinding<T>[];
  readonly card: string;
  readonly summary: string;
}

const LIMIT = 2000;
const levels: readonly ThreatEvidenceLevel[] = [
  'model_inferred',
  'static_tool',
  'test_reproduced',
  'runtime_verified',
];
const rank: Readonly<Record<ThreatEvidenceLevel, number>> = {
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
};
const key = (identity: ThreatAlertIdentity) =>
  JSON.stringify([
    identity.installationId,
    identity.repositoryId,
    identity.toolId,
    identity.alertNumber,
  ]);
const validId = (value: unknown): value is string => {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) return false;
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return false;
  }
  return true;
};

/**
 * Correlates authorized normalized alerts with caller-verified reproduction outcomes.
 * The caller establishes authorization, head binding, outcome provenance, and each
 * finding-to-alert association. Alert locations or scanner output never establish it.
 */
export function correlateThreatCiEvidence<T extends ThreatFinding>(
  input: ThreatCiCorrelationInput<T>,
): ThreatCiCorrelationProjection<T> {
  if (
    !input ||
    !input.scope ||
    !Array.isArray(input.findings) ||
    !Array.isArray(input.associations)
  )
    throw new NormalizationError('invalid_input');
  if (input.findings.length > LIMIT || input.associations.length > LIMIT)
    throw new NormalizationError('size_limit');
  const availability = projectThreatCiAvailability(input.scope, input.snapshot);
  const findingIds = new Set<string>();
  for (const finding of input.findings) {
    if (
      !finding ||
      !validId(finding.id) ||
      findingIds.has(finding.id) ||
      !levels.includes(finding.evidenceLevel) ||
      typeof finding.headSha !== 'string'
    )
      throw new NormalizationError('invalid_input');
    if (finding.headSha !== input.scope.headSha) throw new NormalizationError('invalid_provenance');
    findingIds.add(finding.id);
  }
  const alertKeys = new Set<string>();
  if (input.snapshot.status === 'complete')
    for (const alert of input.snapshot.alerts) alertKeys.add(key(alert.identity));
  const seen = new Set<string>();
  const byFinding = new Map<string, ThreatOutcomeAssociation>();
  for (const association of input.associations) {
    const alert = association?.alert;
    if (
      !association ||
      !findingIds.has(association.findingId) ||
      !alert ||
      !Number.isSafeInteger(alert.installationId) ||
      !Number.isSafeInteger(alert.repositoryId) ||
      !Number.isSafeInteger(alert.alertNumber) ||
      alert.alertNumber < 1 ||
      !validId(alert.toolId) ||
      !['test_reproduced', 'runtime_verified', 'not_reproduced', 'not_verified'].includes(
        association.outcome,
      ) ||
      typeof association.verified !== 'boolean'
    )
      throw new NormalizationError('invalid_input');
    if (
      alert.installationId !== input.scope.installationId ||
      alert.repositoryId !== input.scope.repositoryId
    )
      throw new NormalizationError('invalid_provenance');
    const alertKey = key(alert);
    if (input.snapshot.status === 'complete' && !alertKeys.has(alertKey))
      throw new NormalizationError('invalid_provenance');
    const pair = JSON.stringify([association.findingId, alertKey]);
    if (seen.has(pair) || byFinding.has(association.findingId))
      throw new NormalizationError('invalid_provenance');
    seen.add(pair);
    byFinding.set(association.findingId, association);
  }
  const findings = input.findings.map((finding) => {
    const association = byFinding.get(finding.id);
    if (availability.availability === 'unknown')
      return { finding: { ...finding }, correlation: 'unknown' as const, promoted: false };
    if (availability.availability === 'confirmed_absence')
      return { finding: { ...finding }, correlation: 'absent' as const, promoted: false };
    if (
      !association ||
      !association.verified ||
      (association.outcome !== 'test_reproduced' && association.outcome !== 'runtime_verified')
    )
      return { finding: { ...finding }, correlation: 'unmatched' as const, promoted: false };
    const level: 'test_reproduced' | 'runtime_verified' = association.outcome;
    const currentLevel: ThreatEvidenceLevel = finding.evidenceLevel;
    const promoted = rank[level] > rank[currentLevel];
    return {
      finding: promoted ? { ...finding, evidenceLevel: level } : { ...finding },
      correlation: 'matched' as const,
      promoted,
    };
  });
  return {
    availability: availability.availability,
    findings,
    card: availability.card,
    summary: availability.summary,
  };
}
