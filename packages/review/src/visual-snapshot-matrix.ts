import {
  assessVisualGuardEvidence,
  type VisualGuardEvidence,
  type VisualGuardFinding,
} from './visualguard-evidence.js';

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const MAX_VARIANTS = 500;
const MAX_FINGERPRINTS_PER_OUTCOME = 100;

export interface VisualSnapshotVariant {
  readonly story: string;
  readonly viewport: string;
  readonly theme: string;
  readonly browser: string;
}

export interface VisualSnapshotOutcome extends VisualSnapshotVariant {
  readonly headSha: string;
  readonly status: 'passed' | 'failed' | 'skipped';
  readonly baseline: 'verified' | 'unverified';
  /** Finding fingerprints are supplied independently from the variant identity. */
  readonly findingFingerprints: readonly string[];
}

export interface VisualSnapshotMatrixInput {
  readonly currentHeadSha: string;
  readonly expected: readonly VisualSnapshotVariant[];
  readonly outcomes: readonly VisualSnapshotOutcome[];
  readonly findings: readonly VisualGuardFinding[];
}

export interface VisualSnapshotVariantResult extends VisualSnapshotVariant {
  readonly status: 'passed' | 'failed' | 'skipped' | 'missing' | 'conflict' | 'stale';
  readonly baseline: 'verified' | 'unverified' | 'unknown';
}

export interface VisualSnapshotMatrixAssessment {
  readonly variants: readonly VisualSnapshotVariantResult[];
  readonly complete: boolean;
  readonly evidence: ReturnType<typeof assessVisualGuardEvidence>;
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
    throw new Error('Invalid VisualGuard expected variant');
  }
}

/**
 * Assess a bounded, already-sanitized collection for a trusted reviewed head.
 * The caller remains responsible for authorization, provenance, and fingerprint truth.
 */
export function assessVisualSnapshotMatrix(
  input: VisualSnapshotMatrixInput,
): VisualSnapshotMatrixAssessment {
  if (!SHA_PATTERN.test(input.currentHeadSha)) {
    throw new Error('Invalid VisualGuard current head SHA');
  }
  if (
    !Array.isArray(input.expected) ||
    input.expected.length === 0 ||
    input.expected.length > MAX_VARIANTS
  ) {
    throw new Error('VisualGuard expected variant set must contain 1 to 500 entries');
  }
  const expectedByKey = new Map<string, VisualSnapshotVariant>();
  for (const variant of input.expected) {
    validateVariant(variant);
    const key = variantKey(variant);
    if (expectedByKey.has(key)) throw new Error('Duplicate VisualGuard expected variant');
    expectedByKey.set(key, variant);
  }

  const outcomesByKey = new Map<string, VisualSnapshotOutcome[]>();
  const staleKeys = new Set<string>();
  for (const outcome of input.outcomes) {
    validateVariant(outcome);
    const key = variantKey(outcome);
    if (!expectedByKey.has(key)) continue;
    if (outcome.headSha !== input.currentHeadSha) {
      staleKeys.add(key);
      continue;
    }
    if (
      !['passed', 'failed', 'skipped'].includes(outcome.status) ||
      !['verified', 'unverified'].includes(outcome.baseline) ||
      !Array.isArray(outcome.findingFingerprints) ||
      outcome.findingFingerprints.length > MAX_FINGERPRINTS_PER_OUTCOME ||
      outcome.findingFingerprints.some((fingerprint) => !validText(fingerprint))
    ) {
      throw new Error('Invalid VisualGuard completed outcome');
    }
    const group = outcomesByKey.get(key) ?? [];
    group.push(outcome);
    outcomesByKey.set(key, group);
  }

  let complete = true;
  const evidence: VisualGuardEvidence[] = [];
  const variants = [...expectedByKey].map(([key, variant]): VisualSnapshotVariantResult => {
    const entries = outcomesByKey.get(key) ?? [];
    if (entries.length === 0) {
      complete = false;
      return { ...variant, status: staleKeys.has(key) ? 'stale' : 'missing', baseline: 'unknown' };
    }
    const signatures = new Set(
      entries.map((item) =>
        JSON.stringify([item.status, item.baseline, [...item.findingFingerprints].sort()]),
      ),
    );
    if (signatures.size > 1) {
      complete = false;
      return { ...variant, status: 'conflict', baseline: 'unknown' };
    }
    const outcome = entries[0]!;
    if (outcome.status === 'skipped') {
      complete = false;
      return { ...variant, status: 'skipped', baseline: outcome.baseline };
    }
    if (outcome.baseline !== 'verified') {
      complete = false;
      return { ...variant, status: outcome.status, baseline: 'unverified' };
    }
    const hasCorrelations = outcome.status === 'failed' && outcome.findingFingerprints.length > 0;
    const fingerprints = hasCorrelations
      ? outcome.findingFingerprints
      : [`\u0000visualguard-coverage:${key}`];
    for (const fingerprint of fingerprints) {
      evidence.push({
        headSha: input.currentHeadSha,
        fingerprint,
        ciOrigin: true,
        tier: 1,
        source: 'test',
        evidenceLevel: 'test_reproduced',
        outcome: hasCorrelations ? 'reproduced' : 'passed',
      });
    }
    return { ...variant, status: outcome.status, baseline: 'verified' };
  });

  return {
    variants,
    complete,
    evidence: assessVisualGuardEvidence(input.findings, {
      currentHeadSha: input.currentHeadSha,
      complete,
      evidence,
    }),
  };
}
