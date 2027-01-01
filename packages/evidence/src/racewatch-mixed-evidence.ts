import type { AnnotationScope } from './check-annotation-ingestion.js';
import type { RaceWatchLevel, RaceWatchObservation } from './race-watch.js';
import {
  assessRaceWatchFindings as assessDetectorPairFindings,
  type RaceWatchDetectorReport,
  type RaceWatchPairFinding,
} from './racewatch-detector-pairs.js';
import {
  assessRaceWatchFindings as assessFingerprintFindings,
  type RaceWatchFindingInput,
} from './racewatch-finding-projection.js';
import { NormalizationError } from './sarif.js';

const levels: readonly RaceWatchLevel[] = [
  'model_inferred',
  'static_tool',
  'test_reproduced',
  'runtime_verified',
];

export type RaceWatchAvailabilityStatus = 'available' | 'none' | 'unknown';

export type RaceWatchMixedFindingInput = RaceWatchFindingInput & {
  readonly accesses?: RaceWatchPairFinding['accesses'];
};

export interface RaceWatchMixedDetectorSnapshot {
  readonly complete: boolean;
  readonly reports: readonly RaceWatchDetectorReport[];
}

export interface RaceWatchMixedObservationSnapshot {
  readonly complete: boolean;
  readonly items: readonly RaceWatchObservation[];
}

export interface RaceWatchSourceAssessment {
  readonly complete: boolean;
  readonly status: RaceWatchAvailabilityStatus;
  readonly card: string;
  readonly summary: string;
}

export interface RaceWatchMixedEvidenceProjection<T extends RaceWatchMixedFindingInput> {
  readonly findings: readonly (Omit<T, 'evidenceLevel'> & {
    readonly evidenceLevel: RaceWatchLevel;
    readonly detectorPairLevel: RaceWatchLevel | null;
    readonly fingerprintLevel: RaceWatchLevel | null;
  })[];
  readonly card: string;
  readonly summary: string;
  readonly complete: boolean;
  readonly status: RaceWatchAvailabilityStatus;
  readonly sources: {
    readonly detectorPairs: RaceWatchSourceAssessment;
    readonly fingerprintObservations: RaceWatchSourceAssessment;
  };
}

function classifySourceStatus(complete: boolean, card: string): RaceWatchAvailabilityStatus {
  if (!complete || card === 'RaceWatch observation availability is unknown.') return 'unknown';
  if (card === 'No RaceWatch observations available.') return 'none';
  return 'available';
}

/**
 * Composes separate detector-pair and fingerprint-based RaceWatch assessments for one
 * offline, head-bound finding roster. Both existing assessors enforce provenance and
 * workload bounds; trust, raw log parsing, live ingestion, and review policy remain
 * outside this module.
 */
export function assessRaceWatchMixedEvidence<T extends RaceWatchMixedFindingInput>(
  scope: AnnotationScope,
  findings: readonly T[],
  detectorSnapshot: RaceWatchMixedDetectorSnapshot,
  observationSnapshot: RaceWatchMixedObservationSnapshot,
): RaceWatchMixedEvidenceProjection<T> {
  if (!Array.isArray(findings) || !detectorSnapshot || !observationSnapshot) {
    throw new NormalizationError('invalid_input');
  }

  const pairFindings: RaceWatchPairFinding[] = [];
  for (const finding of findings) {
    if (!finding || typeof finding !== 'object') {
      throw new NormalizationError('invalid_input');
    }
    if ('accesses' in finding && finding.accesses !== undefined) {
      pairFindings.push(finding as unknown as RaceWatchPairFinding);
    }
  }

  const detectorResult = assessDetectorPairFindings(scope, pairFindings, detectorSnapshot);
  const fingerprintResult = assessFingerprintFindings(scope, findings, observationSnapshot);

  const detectorLevelByFingerprint = new Map<string, RaceWatchLevel>();
  for (const assessed of detectorResult.findings) {
    detectorLevelByFingerprint.set(assessed.fingerprint, assessed.evidenceLevel);
  }

  const detectorSource: RaceWatchSourceAssessment = Object.freeze({
    complete: detectorSnapshot.complete,
    status: classifySourceStatus(detectorSnapshot.complete, detectorResult.card),
    card: detectorResult.card,
    summary: detectorResult.summary,
  });

  const fingerprintSource: RaceWatchSourceAssessment = Object.freeze({
    complete: observationSnapshot.complete,
    status: classifySourceStatus(observationSnapshot.complete, fingerprintResult.card),
    card: fingerprintResult.card,
    summary: fingerprintResult.summary,
  });

  const complete = detectorSource.complete && fingerprintSource.complete;
  const hasAvailable =
    detectorSource.status === 'available' || fingerprintSource.status === 'available';
  const status: RaceWatchAvailabilityStatus = !complete
    ? 'unknown'
    : hasAvailable
      ? 'available'
      : 'none';
  const message = !complete
    ? hasAvailable
      ? 'RaceWatch observation availability is unknown for at least one source; available observations were applied.'
      : 'RaceWatch observation availability is unknown.'
    : status === 'none'
      ? 'No RaceWatch observations available.'
      : 'RaceWatch observations available.';

  const projected = findings.map((finding, index) => {
    const baselineRank = levels.indexOf(finding.evidenceLevel);
    const detectorPairLevel = detectorLevelByFingerprint.get(finding.fingerprint) ?? null;
    const fingerprintLevel = fingerprintResult.findings[index]!.evidenceLevel;
    const detectorRank =
      detectorPairLevel === null ? baselineRank : levels.indexOf(detectorPairLevel);
    const fingerprintRank = levels.indexOf(fingerprintLevel);
    const composedRank = Math.max(baselineRank, detectorRank, fingerprintRank);
    return Object.freeze({
      ...finding,
      evidenceLevel: levels[composedRank]!,
      detectorPairLevel,
      fingerprintLevel,
    });
  });

  return Object.freeze({
    findings: Object.freeze(projected),
    card: message,
    summary: message,
    complete,
    status,
    sources: Object.freeze({
      detectorPairs: detectorSource,
      fingerprintObservations: fingerprintSource,
    }),
  });
}
