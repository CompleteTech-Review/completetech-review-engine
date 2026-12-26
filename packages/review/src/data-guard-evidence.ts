import { z } from 'zod';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const evidenceSchema = scopeSchema
  .extend({
    findingId: z.string().trim().min(1).max(200),
    tool: z.enum(['temporary-database-migration', 'explain', 'pgtap']),
    tier: z.union([z.literal(1), z.literal(2)]),
    outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
    evidenceLevel: z.enum(['test_reproduced', 'runtime_verified']),
    evidenceRef: z.string().trim().min(1).max(200),
  })
  .refine((item) =>
    item.tool === 'explain'
      ? item.evidenceLevel === 'runtime_verified'
      : item.evidenceLevel === 'test_reproduced',
  );
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: z.string().trim().min(1).max(200),
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool']),
  }),
  complete: z.boolean(),
  evidence: z.array(evidenceSchema).max(1000),
});

/**
 * Offline assessment of a trusted, normalized snapshot. The caller must authorize
 * the scope, verify execution and independently establish each finding association.
 * This function does not authenticate reports or establish snapshot completeness.
 */
export function assessDataGuardEvidence(input: unknown) {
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
    throw new Error('DataGuard evidence scope mismatch');
  const matched = evidence.filter(
    (item) => item.findingId === finding.id && item.outcome === 'reproduced',
  );
  const level = matched.some((item) => item.evidenceLevel === 'runtime_verified')
    ? 'runtime_verified'
    : matched.length > 0
      ? 'test_reproduced'
      : finding.evidenceLevel;
  const message = !complete
    ? 'CI evidence availability is unknown; the snapshot is incomplete.'
    : evidence.length === 0
      ? 'No CI evidence is available for this review.'
      : matched.length === 0
        ? 'CI evidence is available, but none reproduces this finding.'
        : 'Matching CI evidence supports this finding.';
  return {
    evidenceLevel: level,
    evidenceRefs: [...new Set(matched.map((item) => item.evidenceRef))].sort(),
    card: message,
    summary: message,
  };
}
