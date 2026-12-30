import { z } from 'zod';
import { assignEvidenceLevel } from '@ctr/core';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const targetSchema = z.strictObject({
  locale: z.string().trim().min(1).max(100),
  direction: z.enum(['ltr', 'rtl']),
});
const evidenceSchema = scopeSchema
  .extend({
    findingId: z
      .string()
      .min(1)
      .refine((id) => id.trim().length > 0),
    tool: z.enum(['playwright-pseudolocalization', 'playwright-rtl-tests']),
    // Tier 2 can also carry trusted normalized specialist evidence.
    tier: z.union([z.literal(1), z.literal(2)]),
    outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
    source: z.enum(['test', 'runtime']),
    evidenceLevel: z.enum(['test_reproduced', 'runtime_verified']),
    evidenceRef: z.string().trim().min(1).max(200),
    locale: z.string().trim().min(1).max(100),
    direction: z.enum(['ltr', 'rtl']),
  })
  .refine((item) => item.evidenceLevel === assignEvidenceLevel(item.source));
const inputSchema = z.strictObject({
  scope: scopeSchema,
  expectedTarget: targetSchema,
  finding: z.strictObject({
    id: z
      .string()
      .min(1)
      .refine((id) => id.trim().length > 0),
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  }),
  complete: z.boolean(),
  evidence: z.array(evidenceSchema).max(1000),
});

/**
 * Offline assessment of a trusted, normalized snapshot. The caller must authorize
 * the scope, verify execution and independently establish each finding association.
 * This function does not authenticate reports or establish snapshot completeness.
 */
export function assessLocaleGuardEvidence(input: unknown) {
  const parsed = inputSchema.parse(input);
  const { scope, expectedTarget, finding, evidence, complete } = parsed;
  if (
    finding.headSha !== scope.headSha ||
    evidence.some(
      (item) =>
        item.installationId !== scope.installationId ||
        item.repositoryId !== scope.repositoryId ||
        item.headSha !== scope.headSha,
    )
  )
    throw new Error('LocaleGuard evidence scope mismatch');
  const matched = adaptLocaleGuardObservations(evidence, expectedTarget, finding.id);
  const level =
    finding.evidenceLevel === 'runtime_verified' ||
    matched.some((item) => item.evidenceLevel === 'runtime_verified')
      ? 'runtime_verified'
      : finding.evidenceLevel === 'test_reproduced' || matched.length > 0
        ? 'test_reproduced'
        : finding.evidenceLevel;
  const message =
    (evidence.length === 0
      ? complete
        ? 'No CI evidence is available for this review.'
        : 'CI evidence availability is unknown.'
      : matched.length === 0
        ? 'CI evidence is available, but none reproduces this finding.'
        : 'Matching CI evidence supports this finding.') +
    (complete ? '' : ' The snapshot is incomplete.');
  return {
    evidenceLevel: level,
    evidenceRefs: [...new Set(matched.map((item) => item.evidenceRef))].sort(),
    card: message,
    summary: message,
  };
}

/** Keep normalized observations available while binding promotion to the caller's trusted target. */
function adaptLocaleGuardObservations(
  observations: z.infer<typeof evidenceSchema>[],
  expectedTarget: z.infer<typeof targetSchema>,
  findingId: string,
) {
  return observations.filter(
    (item) =>
      item.findingId === findingId &&
      item.outcome === 'reproduced' &&
      item.locale === expectedTarget.locale &&
      item.direction === expectedTarget.direction,
  );
}
