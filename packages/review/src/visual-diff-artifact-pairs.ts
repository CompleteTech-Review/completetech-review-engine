import {
  assessVisualSnapshotMatrix,
  type VisualSnapshotMatrixAssessment,
  type VisualSnapshotOutcome,
  type VisualSnapshotVariant,
} from './visual-snapshot-matrix.js';
import type { VisualGuardFinding } from './visualguard-evidence.js';

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const MAX_ARTIFACTS = 2_000;
const MAX_COMPARISONS = 5_000;

export interface VisualDiffArtifact extends VisualSnapshotVariant {
  readonly artifactId: string;
  readonly headSha: string;
}

export interface VisualDiffBaselineSelection extends VisualSnapshotVariant {
  readonly artifactId: string;
}

export interface VisualDiffObservation {
  readonly baselineArtifactId: string;
  readonly candidateArtifactId: string;
  readonly status: 'passed' | 'failed' | 'skipped';
  /** Finding association is supplied separately from artifact and variant identity. */
  readonly findingFingerprints: readonly string[];
}

export interface VisualDiffArtifactPairInput {
  readonly currentHeadSha: string;
  readonly expected: readonly VisualSnapshotVariant[];
  readonly artifacts: readonly VisualDiffArtifact[];
  readonly baselineSelections: readonly VisualDiffBaselineSelection[];
  readonly observations: readonly VisualDiffObservation[];
  readonly findings: readonly VisualGuardFinding[];
}

function validText(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function variantKey(variant: VisualSnapshotVariant): string {
  return JSON.stringify([variant.story, variant.viewport, variant.theme, variant.browser]);
}

function validateVariant(variant: VisualSnapshotVariant): void {
  if (
    !variant ||
    !validText(variant.story) ||
    !validText(variant.viewport) ||
    !validText(variant.theme) ||
    !validText(variant.browser)
  ) {
    throw new Error('Invalid VisualGuard artifact variant');
  }
}

/**
 * Bind normalized comparison observations to their exact selected baseline and current-head
 * candidate before passing admitted outcomes to the visual snapshot matrix.
 */
export function assessVisualDiffArtifactPairs(
  input: VisualDiffArtifactPairInput,
): VisualSnapshotMatrixAssessment {
  if (!SHA_PATTERN.test(input.currentHeadSha)) {
    throw new Error('Invalid VisualGuard current head SHA');
  }
  if (!Array.isArray(input.artifacts) || input.artifacts.length > MAX_ARTIFACTS) {
    throw new Error('VisualGuard artifacts must contain at most 2000 entries');
  }
  if (!Array.isArray(input.baselineSelections) || !Array.isArray(input.observations)) {
    throw new Error('Invalid VisualGuard artifact pair collections');
  }
  if (input.observations.length > MAX_COMPARISONS) {
    throw new Error('VisualGuard comparisons must contain at most 5000 entries');
  }

  const expectedKeys = new Set(
    input.expected.map((variant) => {
      validateVariant(variant);
      return variantKey(variant);
    }),
  );
  const artifacts = new Map<string, VisualDiffArtifact>();
  for (const artifact of input.artifacts) {
    validateVariant(artifact);
    if (!validText(artifact.artifactId) || !SHA_PATTERN.test(artifact.headSha)) {
      throw new Error('Invalid VisualGuard artifact identity');
    }
    if (artifacts.has(artifact.artifactId))
      throw new Error('Duplicate VisualGuard artifact identity');
    artifacts.set(artifact.artifactId, artifact);
  }

  const baselines = new Map<string, string>();
  for (const selection of input.baselineSelections) {
    validateVariant(selection);
    if (!validText(selection.artifactId)) throw new Error('Invalid VisualGuard baseline selection');
    const key = variantKey(selection);
    if (baselines.has(key)) throw new Error('Duplicate VisualGuard baseline selection');
    baselines.set(key, selection.artifactId);
  }

  const admitted: VisualSnapshotOutcome[] = [];
  for (const observation of input.observations) {
    if (
      !observation ||
      !validText(observation.baselineArtifactId) ||
      !validText(observation.candidateArtifactId) ||
      !['passed', 'failed', 'skipped'].includes(observation.status) ||
      !Array.isArray(observation.findingFingerprints) ||
      observation.findingFingerprints.length > 100 ||
      observation.findingFingerprints.some((fingerprint: string) => !validText(fingerprint))
    ) {
      throw new Error('Invalid VisualGuard comparison observation');
    }
    const baseline = artifacts.get(observation.baselineArtifactId);
    const candidate = artifacts.get(observation.candidateArtifactId);
    if (!baseline || !candidate || baseline.artifactId === candidate.artifactId) continue;
    const key = variantKey(candidate);
    if (!expectedKeys.has(key)) continue;
    if (baselines.get(key) !== baseline.artifactId || variantKey(baseline) !== key) {
      continue;
    }
    admitted.push({
      story: candidate.story,
      viewport: candidate.viewport,
      theme: candidate.theme,
      browser: candidate.browser,
      headSha: candidate.headSha,
      status: observation.status,
      baseline: 'verified',
      findingFingerprints: observation.findingFingerprints,
    });
  }

  return assessVisualSnapshotMatrix({
    currentHeadSha: input.currentHeadSha,
    expected: input.expected,
    outcomes: admitted,
    findings: input.findings,
  });
}
