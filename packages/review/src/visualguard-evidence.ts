import { EVIDENCE_RANK, EvidenceLevelSchema, type EvidenceLevel } from '@ctr/core';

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

/**
 * Project already-correlated evidence for one finding. The caller must establish
 * tenant/repository authority, current head, tool provenance, CI origin and that the result
 * actually reproduces this particular finding. This function cannot do so.
 */
export function projectVisualGuardEvidence(
  finding: {
    readonly headSha: string;
    readonly fingerprint: string;
    readonly evidenceLevel: EvidenceLevel;
  },
  evidence: readonly VisualGuardEvidence[],
): { readonly evidenceLevel: EvidenceLevel; readonly card: string; readonly summary: string } {
  if (!/^[0-9a-f]{40}$/.test(finding.headSha) || !finding.fingerprint.trim()) {
    throw new Error('Invalid VisualGuard finding identity');
  }
  let level = EvidenceLevelSchema.parse(finding.evidenceLevel);
  let matched = false;
  for (const item of evidence) {
    if (
      item.headSha !== finding.headSha ||
      item.fingerprint !== finding.fingerprint ||
      item.ciOrigin !== true ||
      (item.tier !== 1 && item.tier !== 2) ||
      item.outcome !== 'reproduced'
    )
      continue;
    const candidate =
      item.source === 'test' && item.evidenceLevel === 'test_reproduced'
        ? 'test_reproduced'
        : item.source === 'runtime' && item.evidenceLevel === 'runtime_verified'
          ? 'runtime_verified'
          : undefined;
    if (candidate === undefined) continue;
    matched = true;
    if (EVIDENCE_RANK[candidate] > EVIDENCE_RANK[level]) level = candidate;
  }
  const message = matched
    ? 'Matching CI evidence reproduces this finding.'
    : 'No matching CI evidence for this finding.';
  return { evidenceLevel: level, card: message, summary: message };
}
