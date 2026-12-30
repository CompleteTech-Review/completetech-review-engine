import { EVIDENCE_RANK, EvidenceLevelSchema, type EvidenceLevel } from '@ctr/core';

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const MATCHED_EVIDENCE_MESSAGE = 'Matching CI evidence reproduces this finding.';
const NO_MATCHING_EVIDENCE_MESSAGE = 'No matching CI evidence for this finding.';

/** A correlation supplied by a trusted caller, not by a report or check annotation. */
export interface VisualGuardEvidence {
  readonly headSha: string;
  readonly fingerprint: string;
  /** True only when the trusted caller has verified the result originated in CI. */
  readonly ciOrigin: boolean;
  readonly tier: number;
  readonly source: string;
  readonly evidenceLevel: string;
  readonly outcome: string;
}

export interface VisualGuardFinding {
  readonly headSha: string;
  readonly fingerprint: string;
  readonly evidenceLevel: EvidenceLevel;
}

export interface VisualGuardEvidenceCollection {
  readonly currentHeadSha: string;
  readonly complete: boolean;
  readonly evidence: readonly VisualGuardEvidence[];
}

export interface VisualGuardFindingProjection {
  readonly evidenceLevel: EvidenceLevel;
  readonly card: string;
  readonly summary: string;
}

export type VisualGuardEvidenceAvailability = 'available' | 'absent' | 'unknown';

export interface VisualGuardReviewAssessment {
  readonly availability: VisualGuardEvidenceAvailability;
  readonly findings: readonly VisualGuardFindingProjection[];
  readonly card: string;
  readonly summary: string;
}

function qualifyingEvidenceLevel(
  item: VisualGuardEvidence,
): 'test_reproduced' | 'runtime_verified' | undefined {
  if (item.ciOrigin !== true || (item.tier !== 1 && item.tier !== 2)) return undefined;
  if (item.source === 'test' && item.evidenceLevel === 'test_reproduced') {
    return 'test_reproduced';
  }
  if (item.source === 'runtime' && item.evidenceLevel === 'runtime_verified') {
    return 'runtime_verified';
  }
  return undefined;
}

/**
 * Project already-correlated evidence for one finding. The caller must establish
 * tenant/repository authority, current head, tool provenance, CI origin and that the result
 * actually reproduces this particular finding. This function cannot do so.
 */
export function projectVisualGuardEvidence(
  finding: VisualGuardFinding,
  evidence: readonly VisualGuardEvidence[],
): VisualGuardFindingProjection {
  if (!SHA_PATTERN.test(finding.headSha) || !finding.fingerprint.trim()) {
    throw new Error('Invalid VisualGuard finding identity');
  }
  let level = EvidenceLevelSchema.parse(finding.evidenceLevel);
  let matched = false;
  for (const item of evidence) {
    if (
      item.headSha !== finding.headSha ||
      item.fingerprint !== finding.fingerprint ||
      item.outcome !== 'reproduced'
    )
      continue;
    const candidate = qualifyingEvidenceLevel(item);
    if (candidate === undefined) continue;
    matched = true;
    if (EVIDENCE_RANK[candidate] > EVIDENCE_RANK[level]) level = candidate;
  }
  const message = matched ? MATCHED_EVIDENCE_MESSAGE : NO_MATCHING_EVIDENCE_MESSAGE;
  return { evidenceLevel: level, card: message, summary: message };
}

/**
 * Assess review-level VisualGuard CI evidence availability alongside individual finding
 * projections. The caller must establish tenant/repository authority, trusted current head,
 * completeness of discovery, tool provenance, CI origin and exact finding correlations.
 */
export function assessVisualGuardEvidence(
  findings: readonly VisualGuardFinding[],
  collection: VisualGuardEvidenceCollection,
): VisualGuardReviewAssessment {
  const { currentHeadSha, complete, evidence } = collection;
  if (!SHA_PATTERN.test(currentHeadSha)) {
    throw new Error('Invalid VisualGuard current head SHA');
  }
  if (typeof complete !== 'boolean') {
    throw new Error('VisualGuard evidence completeness must be explicit');
  }
  const projections = findings.map((finding) => {
    if (finding.headSha !== currentHeadSha) {
      throw new Error('VisualGuard finding head SHA mismatch');
    }
    return projectVisualGuardEvidence(finding, evidence);
  });
  const hasCurrentCiEvidence = evidence.some(
    (item) =>
      item.headSha === currentHeadSha &&
      (item.outcome === 'reproduced' || item.outcome === 'passed') &&
      qualifyingEvidenceLevel(item) !== undefined,
  );
  const hasMatchedFinding = projections.some(
    (projection) => projection.card === MATCHED_EVIDENCE_MESSAGE,
  );
  if (!hasCurrentCiEvidence) {
    const availability: VisualGuardEvidenceAvailability = complete ? 'absent' : 'unknown';
    const message = complete
      ? 'No current CI visual evidence is available for this review.'
      : 'Current CI visual evidence availability is unknown because discovery is incomplete.';
    return { availability, findings: projections, card: message, summary: message };
  }
  const base = hasMatchedFinding
    ? 'Current CI visual evidence is available and reproduces one or more findings.'
    : 'Current CI visual evidence is available, but none reproduces a finding.';
  const message = complete ? base : `${base} Discovery is incomplete.`;
  return { availability: 'available', findings: projections, card: message, summary: message };
}
