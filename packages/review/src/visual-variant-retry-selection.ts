import { z } from 'zod';

const identifier = z.string().min(1).max(200).regex(/\S/u);
const sha = z.string().regex(/^[a-f0-9]{40}$/u);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  reviewedHeadSha: sha,
});
const variantSchema = z.strictObject({
  story: identifier,
  viewport: identifier,
  theme: identifier,
  browser: identifier,
});
const attemptSchema = scopeSchema.extend({
  ...variantSchema.shape,
  attemptId: identifier,
  attemptNumber: z.number().int().min(1).max(100),
  attemptCount: z.number().int().min(1).max(100),
  finalAttemptId: identifier,
  status: z.enum(['passed', 'failed', 'skipped']),
  baseline: z.enum(['verified', 'unverified']),
  findingFingerprints: z.array(identifier).max(100),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  expected: z.array(variantSchema).min(1).max(500),
  attempts: z.array(attemptSchema).max(5000),
});

export type VisualVariantRetryScope = z.infer<typeof scopeSchema>;
export type VisualVariantRetryAttempt = z.infer<typeof attemptSchema>;
export type VisualVariantRetrySelectionInput = z.input<typeof inputSchema>;

export interface VisualVariantRetrySelection {
  readonly expected: readonly z.infer<typeof variantSchema>[];
  readonly outcomes: readonly (z.infer<typeof variantSchema> & {
    readonly headSha: string;
    readonly status: 'passed' | 'failed' | 'skipped';
    readonly baseline: 'verified' | 'unverified';
    readonly findingFingerprints: readonly string[];
  })[];
  readonly missing: readonly z.infer<typeof variantSchema>[];
}

function variantKey(value: z.infer<typeof variantSchema>): string {
  return JSON.stringify([value.story, value.viewport, value.theme, value.browser]);
}

function sameScope(a: VisualVariantRetryScope, b: VisualVariantRetryScope): boolean {
  return (
    a.installationId === b.installationId &&
    a.repositoryId === b.repositoryId &&
    a.reviewedHeadSha === b.reviewedHeadSha
  );
}

/**
 * Selects the attested final retry attempt for each expected visual variant.
 * Inputs are bounded normalized local records; callers still establish their
 * authenticity and the trustworthiness of finalAttemptId and fingerprints.
 */
export function selectVisualVariantRetryOutcomes(
  input: VisualVariantRetrySelectionInput,
): VisualVariantRetrySelection {
  const snapshot = inputSchema.parse(input);
  const expectedKeys = new Set<string>();
  for (const item of snapshot.expected) {
    const key = variantKey(item);
    if (expectedKeys.has(key)) throw new TypeError('Duplicate expected VisualGuard variant');
    expectedKeys.add(key);
  }

  const groups = new Map<string, z.infer<typeof attemptSchema>[]>();
  for (const attempt of snapshot.attempts) {
    if (!sameScope(attempt, snapshot.scope)) {
      throw new TypeError('VisualGuard retry attempt scope mismatch');
    }
    const key = variantKey(attempt);
    if (!expectedKeys.has(key)) continue;
    const group = groups.get(key) ?? [];
    group.push(attempt);
    groups.set(key, group);
  }

  const outcomes: VisualVariantRetrySelection['outcomes'][number][] = [];
  const missing: VisualVariantRetrySelection['missing'][number][] = [];
  for (const expected of snapshot.expected) {
    const group = groups.get(variantKey(expected)) ?? [];
    if (group.length === 0) {
      missing.push(expected);
      continue;
    }
    const first = group[0]!;
    const attemptIds = new Set<string>();
    const attemptNumbers = new Set<number>();
    for (const attempt of group) {
      if (
        attempt.attemptCount !== first.attemptCount ||
        attempt.finalAttemptId !== first.finalAttemptId
      ) {
        throw new TypeError('Inconsistent final VisualGuard retry attempt declaration');
      }
      if (attemptIds.has(attempt.attemptId) || attemptNumbers.has(attempt.attemptNumber)) {
        throw new TypeError('Duplicate or conflicting VisualGuard retry attempt identity');
      }
      attemptIds.add(attempt.attemptId);
      attemptNumbers.add(attempt.attemptNumber);
    }
    const selected = group.find((attempt) => attempt.attemptId === first.finalAttemptId);
    if (!selected) {
      missing.push(expected);
      continue;
    }
    if (selected.attemptNumber !== selected.attemptCount) {
      throw new TypeError('Final VisualGuard retry attempt number is inconsistent');
    }
    outcomes.push({
      story: selected.story,
      viewport: selected.viewport,
      theme: selected.theme,
      browser: selected.browser,
      headSha: selected.reviewedHeadSha,
      status: selected.status,
      baseline: selected.baseline,
      findingFingerprints: [...selected.findingFingerprints],
    });
  }

  return { expected: snapshot.expected, outcomes, missing };
}
