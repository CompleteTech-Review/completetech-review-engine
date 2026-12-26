import { NormalizationError } from './sarif.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';

export type RaceWatchLevel =
  'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
export interface RaceWatchObservation extends AnnotationScope {
  readonly tool: 'go-race-detector' | 'thread-sanitizer' | 'loom' | 'jcstress';
  readonly tier: 1 | 2;
  /** A trusted correlation, never a fingerprint claimed by the uploaded report. */
  readonly findingFingerprint: string;
  /** A trusted execution attestation, not a tool name or report assertion. */
  readonly verification: 'test' | 'runtime';
  /** Trusted confirmation that the execution observed the outcome supporting this finding. */
  readonly supportsFinding: boolean;
}

const levels: readonly RaceWatchLevel[] = [
  'model_inferred',
  'static_tool',
  'test_reproduced',
  'runtime_verified',
];
const tools = ['go-race-detector', 'thread-sanitizer', 'loom', 'jcstress'];
function validScope(scope: AnnotationScope): boolean {
  return (
    !!scope &&
    Number.isSafeInteger(scope.installationId) &&
    scope.installationId > 0 &&
    Number.isSafeInteger(scope.repositoryId) &&
    scope.repositoryId > 0 &&
    typeof scope.headSha === 'string' &&
    /^[a-f0-9]{40}$/.test(scope.headSha)
  );
}

/** Pure assessment of an authorized, trusted snapshot. This does not authenticate,
 * fetch, normalize, correlate, persist or publish observations. */
export function assessRaceWatchEvidence(
  scope: AnnotationScope,
  finding: {
    readonly fingerprint: string;
    readonly headSha: string;
    readonly evidenceLevel: RaceWatchLevel;
  },
  snapshot: { readonly complete: boolean; readonly items: readonly RaceWatchObservation[] },
): { readonly evidenceLevel: RaceWatchLevel; readonly card: string; readonly summary: string } {
  if (
    !validScope(scope) ||
    !finding ||
    typeof finding.fingerprint !== 'string' ||
    finding.headSha !== scope.headSha ||
    !finding.fingerprint.trim() ||
    finding.fingerprint.length > 1024 ||
    !levels.includes(finding.evidenceLevel) ||
    !snapshot ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.items) ||
    snapshot.items.length > 2000
  )
    throw new NormalizationError('invalid_input');
  let rank = levels.indexOf(finding.evidenceLevel);
  for (const item of snapshot.items) {
    if (
      !validScope(item) ||
      item.installationId !== scope.installationId ||
      item.repositoryId !== scope.repositoryId ||
      item.headSha !== scope.headSha ||
      !tools.includes(item.tool) ||
      (item.tier !== 1 && item.tier !== 2) ||
      typeof item.findingFingerprint !== 'string' ||
      !item.findingFingerprint.trim() ||
      item.findingFingerprint.length > 1024 ||
      (item.verification !== 'test' && item.verification !== 'runtime') ||
      typeof item.supportsFinding !== 'boolean'
    )
      throw new NormalizationError('invalid_provenance');
    if (
      snapshot.complete &&
      item.supportsFinding &&
      item.findingFingerprint === finding.fingerprint
    )
      rank = Math.max(rank, item.verification === 'runtime' ? 3 : 2);
  }
  const message = !snapshot.complete
    ? 'RaceWatch observation availability is unknown.'
    : snapshot.items.length === 0
      ? 'No RaceWatch observations available.'
      : 'RaceWatch observations available.';
  return Object.freeze({ evidenceLevel: levels[rank]!, card: message, summary: message });
}
