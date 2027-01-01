import {
  assessVisualDiffArtifactPairs,
  type VisualDiffArtifact,
  type VisualDiffBaselineSelection,
  type VisualDiffObservation,
} from './visual-diff-artifact-pairs.js';
import type {
  VisualSnapshotMatrixAssessment,
  VisualSnapshotVariant,
} from './visual-snapshot-matrix.js';
import type { VisualGuardFinding } from './visualguard-evidence.js';

const MAX_VARIANTS = 500;
const MAX_INVENTORIES = 2_000;
const MAX_ATTEMPTS = 5_000;
const MAX_ATTEMPTS_PER_VARIANT = 100;
const MAX_FINGERPRINTS_PER_ATTEMPT = 100;

export interface VisualDiffVariantAttemptInventory extends VisualSnapshotVariant {
  readonly attemptCount: number;
  readonly finalAttemptId: string;
}

export interface VisualDiffAttemptObservation extends VisualSnapshotVariant, VisualDiffObservation {
  readonly attemptId: string;
  readonly attemptNumber: number;
}

export interface VisualDiffFinalAttemptInput {
  readonly currentHeadSha: string;
  readonly expected: readonly VisualSnapshotVariant[];
  readonly artifacts: readonly VisualDiffArtifact[];
  readonly baselineSelections: readonly VisualDiffBaselineSelection[];
  readonly attemptInventories: readonly VisualDiffVariantAttemptInventory[];
  readonly attempts: readonly VisualDiffAttemptObservation[];
  readonly findings: readonly VisualGuardFinding[];
}

export interface VisualDiffSelectedAttempt extends VisualSnapshotVariant {
  readonly attemptId: string;
  readonly attemptNumber: number;
  readonly baselineArtifactId: string;
  readonly candidateArtifactId: string;
  readonly status: 'passed' | 'failed' | 'skipped';
}

export interface VisualDiffFinalAttemptAssessment extends VisualSnapshotMatrixAssessment {
  readonly selectedAttempts: readonly VisualDiffSelectedAttempt[];
  readonly incompleteVariants: readonly VisualSnapshotVariant[];
}

function validText(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function validAttemptNumber(value: number): boolean {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MAX_ATTEMPTS_PER_VARIANT
  );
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
 * Select the final comparison observation for each expected variant from a trusted
 * per-variant attempt inventory, then delegate pairing and matrix evaluation to
 * `assessVisualDiffArtifactPairs`.
 */
export function assessVisualDiffFinalAttempts(
  input: VisualDiffFinalAttemptInput,
): VisualDiffFinalAttemptAssessment {
  if (
    !Array.isArray(input.expected) ||
    input.expected.length === 0 ||
    input.expected.length > MAX_VARIANTS
  ) {
    throw new Error('VisualGuard expected variant set must contain 1 to 500 entries');
  }
  if (
    !Array.isArray(input.attemptInventories) ||
    input.attemptInventories.length > MAX_INVENTORIES
  ) {
    throw new Error('VisualGuard attempt inventories must contain at most 2000 entries');
  }
  if (!Array.isArray(input.attempts) || input.attempts.length > MAX_ATTEMPTS) {
    throw new Error('VisualGuard attempts must contain at most 5000 entries');
  }

  const expectedByKey = new Map<string, VisualSnapshotVariant>();
  for (const variant of input.expected) {
    validateVariant(variant);
    const key = variantKey(variant);
    if (expectedByKey.has(key)) throw new Error('Duplicate VisualGuard expected variant');
    expectedByKey.set(key, variant);
  }

  const inventoriesByKey = new Map<string, VisualDiffVariantAttemptInventory>();
  for (const inventory of input.attemptInventories) {
    validateVariant(inventory);
    if (!validAttemptNumber(inventory.attemptCount) || !validText(inventory.finalAttemptId)) {
      throw new Error('Invalid VisualGuard attempt inventory');
    }
    const key = variantKey(inventory);
    if (inventoriesByKey.has(key)) {
      throw new Error('Duplicate VisualGuard attempt inventory');
    }
    inventoriesByKey.set(key, inventory);
  }

  const attemptsByKey = new Map<string, VisualDiffAttemptObservation[]>();
  const attemptIdsByKey = new Map<string, Set<string>>();
  const attemptNumbersByKey = new Map<string, Set<number>>();
  for (const attempt of input.attempts) {
    validateVariant(attempt);
    if (
      !validText(attempt.attemptId) ||
      !validAttemptNumber(attempt.attemptNumber) ||
      !validText(attempt.baselineArtifactId) ||
      !validText(attempt.candidateArtifactId) ||
      !['passed', 'failed', 'skipped'].includes(attempt.status) ||
      !Array.isArray(attempt.findingFingerprints) ||
      attempt.findingFingerprints.length > MAX_FINGERPRINTS_PER_ATTEMPT ||
      attempt.findingFingerprints.some((fingerprint: string) => !validText(fingerprint))
    ) {
      throw new Error('Invalid VisualGuard attempt observation');
    }
    const key = variantKey(attempt);
    const ids = attemptIdsByKey.get(key) ?? new Set<string>();
    const numbers = attemptNumbersByKey.get(key) ?? new Set<number>();
    if (ids.has(attempt.attemptId) || numbers.has(attempt.attemptNumber)) {
      throw new Error('Duplicate VisualGuard attempt identity');
    }
    ids.add(attempt.attemptId);
    numbers.add(attempt.attemptNumber);
    attemptIdsByKey.set(key, ids);
    attemptNumbersByKey.set(key, numbers);
    const group = attemptsByKey.get(key) ?? [];
    group.push(attempt);
    attemptsByKey.set(key, group);
  }

  const selectedObservations: VisualDiffObservation[] = [];
  const selectedAttempts: VisualDiffSelectedAttempt[] = [];
  const incompleteVariants: VisualSnapshotVariant[] = [];

  for (const [key, variant] of expectedByKey) {
    const inventory = inventoriesByKey.get(key);
    const group = attemptsByKey.get(key) ?? [];
    if (!inventory || group.length !== inventory.attemptCount) {
      incompleteVariants.push(variant);
      continue;
    }
    const numbers = attemptNumbersByKey.get(key) ?? new Set<number>();
    let contiguous = true;
    for (let number = 1; number <= inventory.attemptCount; number++) {
      if (!numbers.has(number)) {
        contiguous = false;
        break;
      }
    }
    if (!contiguous) {
      incompleteVariants.push(variant);
      continue;
    }
    const finalAttempt = group.find((item) => item.attemptId === inventory.finalAttemptId);
    if (!finalAttempt || finalAttempt.attemptNumber !== inventory.attemptCount) {
      incompleteVariants.push(variant);
      continue;
    }
    selectedAttempts.push({
      story: variant.story,
      viewport: variant.viewport,
      theme: variant.theme,
      browser: variant.browser,
      attemptId: finalAttempt.attemptId,
      attemptNumber: finalAttempt.attemptNumber,
      baselineArtifactId: finalAttempt.baselineArtifactId,
      candidateArtifactId: finalAttempt.candidateArtifactId,
      status: finalAttempt.status,
    });
    selectedObservations.push({
      baselineArtifactId: finalAttempt.baselineArtifactId,
      candidateArtifactId: finalAttempt.candidateArtifactId,
      status: finalAttempt.status,
      findingFingerprints: [...finalAttempt.findingFingerprints],
    });
  }

  const assessment = assessVisualDiffArtifactPairs({
    currentHeadSha: input.currentHeadSha,
    expected: input.expected,
    artifacts: input.artifacts,
    baselineSelections: input.baselineSelections,
    observations: selectedObservations,
    findings: input.findings,
  });

  return {
    ...assessment,
    selectedAttempts,
    incompleteVariants,
  };
}
