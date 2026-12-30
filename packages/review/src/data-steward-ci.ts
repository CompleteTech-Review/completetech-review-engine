import { z } from 'zod';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
});
const evidenceSchema = scopeSchema.extend({
  findingId: z.string().min(1).max(512).regex(/\S/),
  tool: z.enum(['great-expectations', 'pandera', 'dbt-tests', 'retention-harness']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
  evidenceRef: z.string().trim().min(1).max(200),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: z.string().min(1).max(512).regex(/\S/),
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
    evidenceLevel: z.literal('model_inferred'),
  }),
  complete: z.boolean(),
  evidence: z.array(evidenceSchema).max(1000),
});

/**
 * Offline projection of a trusted normalized snapshot. The caller must authorize
 * the review scope and sources, verify execution and tier, and independently
 * establish each finding association. This does not authenticate or ingest CI.
 */
export function assessDataStewardCi(input: unknown, reviewScope: unknown) {
  let parsedInput: z.infer<typeof inputSchema>;
  let review: z.infer<typeof scopeSchema>;
  try {
    parsedInput = inputSchema.parse(input);
    review = scopeSchema.parse(reviewScope);
  } catch {
    throw new Error('Invalid DataSteward CI evidence summary');
  }
  const { scope, finding, complete, evidence } = parsedInput;
  const matchesScope = (item: z.infer<typeof scopeSchema>) =>
    item.installationId === scope.installationId &&
    item.repositoryId === scope.repositoryId &&
    item.headSha === scope.headSha;
  if (
    !matchesScope(review) ||
    finding.headSha !== scope.headSha ||
    evidence.some((item) => !matchesScope(item))
  ) {
    throw new Error('DataSteward CI evidence scope mismatch');
  }
  const matched = evidence.filter(
    (item) => item.findingId === finding.id && item.outcome === 'reproduced',
  );
  const evidenceLevel = matched.some((item) => item.source === 'runtime')
    ? 'runtime_verified'
    : matched.length
      ? 'test_reproduced'
      : finding.evidenceLevel;
  const message =
    (evidence.length === 0
      ? complete
        ? 'No CI evidence is available for this review.'
        : 'CI evidence availability is unknown.'
      : matched.length
        ? 'Matching CI evidence supports this finding.'
        : 'CI evidence is available, but none of the available records reproduces this finding.') +
    (complete ? '' : ' The snapshot is incomplete.');
  return {
    evidenceLevel,
    evidenceRefs: [...new Set(matched.map((item) => item.evidenceRef))].sort(),
    card: message,
    summary: message,
  };
}
