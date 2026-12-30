import { z } from 'zod';
import { assignEvidenceLevel } from '@ctr/core';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const evidenceSchema = scopeSchema
  .extend({
    findingId: z.string().min(1).regex(/\S/),
    tool: z.enum(['k6-stress', 'toxiproxy', 'broker-diagnostics']),
    // Tier 2 can also carry trusted normalized specialist evidence.
    tier: z.union([z.literal(1), z.literal(2)]),
    outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
    source: z.enum(['test', 'runtime']),
    evidenceLevel: z.enum(['test_reproduced', 'runtime_verified']),
    evidenceRef: z
      .string()
      .max(200)
      .refine((ref) => ref.trim().length > 0),
  })
  .refine((item) => item.evidenceLevel === assignEvidenceLevel(item.source));
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: z.string().min(1).regex(/\S/),
    headSha: sha,
    evidenceLevel: z.literal('model_inferred'),
  }),
  complete: z.boolean(),
  evidence: z.array(evidenceSchema).max(1000),
});

/**
 * Offline assessment of a trusted, normalized snapshot. The caller must authorize
 * the scope, verify execution and independently establish each finding association.
 * This function does not authenticate reports or establish snapshot completeness.
 */
export function assessScaleArchitectEvidence(input: unknown) {
  const parsed = inputSchema.parse(input);
  const { scope, finding, evidence, complete } = parsed;
  if (
    finding.headSha !== scope.headSha ||
    evidence.some(
      (item) =>
        item.installationId !== scope.installationId ||
        item.repositoryId !== scope.repositoryId ||
        item.headSha !== scope.headSha,
    )
  )
    throw new Error('ScaleArchitect evidence scope mismatch');
  const matched = evidence.filter(
    (item) => item.findingId === finding.id && item.outcome === 'reproduced',
  );
  const level = matched.some((item) => item.evidenceLevel === 'runtime_verified')
    ? 'runtime_verified'
    : matched.length > 0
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
