import { z } from 'zod';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
});
const levelSchema = z.enum([
  'model_inferred',
  'static_tool',
  'test_reproduced',
  'runtime_verified',
]);
const observationSchema = scopeSchema.extend({
  findingId: z.string().min(1).max(512).regex(/\S/),
  tool: z.enum(['promptfoo', 'deepeval', 'garak']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
  evidenceRef: z
    .string()
    .max(200)
    .refine((ref) => ref.trim().length > 0),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: z.string().min(1).max(512).regex(/\S/),
    headSha: scopeSchema.shape.headSha,
    evidenceLevel: levelSchema,
  }),
  complete: z.boolean(),
  evidence: z.array(observationSchema).max(1000),
});

/** Pure projection of trusted observations; the caller must authorize scope and
 * independently verify tool execution, outcome, tier and finding correlation. */
export function assessModelGuardCi(input: unknown) {
  const { scope, finding, complete, evidence } = inputSchema.parse(input);
  if (
    finding.headSha !== scope.headSha ||
    evidence.some(
      (item) =>
        item.installationId !== scope.installationId ||
        item.repositoryId !== scope.repositoryId ||
        item.headSha !== scope.headSha,
    )
  ) {
    throw new Error('ModelGuard CI evidence scope mismatch');
  }
  const matched = evidence.filter(
    (item) => item.findingId === finding.id && item.outcome === 'reproduced',
  );
  const levels = levelSchema.options;
  let evidenceLevel = finding.evidenceLevel;
  for (const item of matched) {
    const candidate = item.source === 'runtime' ? 'runtime_verified' : 'test_reproduced';
    if (levels.indexOf(candidate) > levels.indexOf(evidenceLevel)) evidenceLevel = candidate;
  }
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
    evidenceLevel,
    evidenceRefs: [...new Set(matched.map((item) => item.evidenceRef))].sort(),
    card: message,
    summary: message,
  };
}
