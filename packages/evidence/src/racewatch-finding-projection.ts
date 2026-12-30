import { NormalizationError } from './sarif.js';
import {
  assessRaceWatchEvidence,
  type RaceWatchLevel,
  type RaceWatchObservation,
} from './race-watch.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';

const MAX_FINDINGS = 2_000;
const MAX_COMPARISONS = 20_000;

export interface RaceWatchFindingInput {
  readonly fingerprint: string;
  readonly headSha: string;
  readonly evidenceLevel: RaceWatchLevel;
}

export interface RaceWatchFindingsProjection<T extends RaceWatchFindingInput> {
  readonly findings: readonly (Omit<T, 'evidenceLevel'> & {
    readonly evidenceLevel: RaceWatchLevel;
  })[];
  readonly card: string;
  readonly summary: string;
}

/**
 * Projects one caller-authorized, scoped RaceWatch snapshot over a bounded finding
 * collection. Trust, ingestion and publication remain responsibilities of the caller.
 */
export function assessRaceWatchFindings<T extends RaceWatchFindingInput>(
  scope: AnnotationScope,
  findings: readonly T[],
  snapshot: { readonly complete: boolean; readonly items: readonly RaceWatchObservation[] },
): RaceWatchFindingsProjection<T> {
  if (
    !scope ||
    !Array.isArray(findings) ||
    findings.length > MAX_FINDINGS ||
    !snapshot ||
    !Array.isArray(snapshot.items) ||
    Math.max(1, findings.length) * snapshot.items.length > MAX_COMPARISONS
  ) {
    throw new NormalizationError('invalid_input');
  }

  const fingerprints = new Set<string>();
  for (const finding of findings) {
    if (
      !finding ||
      typeof finding.fingerprint !== 'string' ||
      fingerprints.has(finding.fingerprint)
    ) {
      throw new NormalizationError('invalid_input');
    }
    fingerprints.add(finding.fingerprint);
    if (finding.headSha !== scope.headSha) throw new NormalizationError('invalid_input');
  }

  // The single-finding assessor owns snapshot and scope validation, including for an
  // empty collection where there is no real finding to pass through it.
  const assessed = findings.map((finding) => assessRaceWatchEvidence(scope, finding, snapshot));
  const availability =
    assessed[0] ??
    assessRaceWatchEvidence(
      scope,
      {
        fingerprint: '__racewatch_collection_availability__',
        headSha: scope.headSha,
        evidenceLevel: 'model_inferred',
      },
      snapshot,
    );

  return Object.freeze({
    findings: Object.freeze(
      findings.map((finding, index) =>
        Object.freeze({ ...finding, evidenceLevel: assessed[index]!.evidenceLevel }),
      ),
    ),
    card: availability.card,
    summary: availability.summary,
  });
}
