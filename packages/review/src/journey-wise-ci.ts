import { z } from 'zod';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
});
const findingIdSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((id) => id === id.trim());
const evidenceSchema = scopeSchema.extend({
  findingId: findingIdSchema,
  kind: z.enum(['playwright-journey', 'screenshot', 'trace']),
  tier: z.union([z.literal(1), z.literal(2)]),
  outcome: z.enum(['observed', 'test_reproduced', 'runtime_verified']),
  evidenceRef: z.string().trim().min(1).max(1024),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: findingIdSchema,
    evidenceLevel: z.literal('model_inferred'),
  }),
  complete: z.boolean(),
  evidence: z.array(evidenceSchema).max(2000),
});
const headBoundInputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: findingIdSchema,
    headSha: scopeSchema.shape.headSha,
    evidenceLevel: z.literal('model_inferred'),
  }),
  complete: z.boolean(),
  evidence: z.array(evidenceSchema).max(2000),
});

/** The caller must authorize and normalize records, verify their outcomes and finding links,
 * and establish snapshot completeness. This function does not authenticate those claims. */
export function evaluateJourneyWiseCi(input: unknown) {
  const { scope, finding, complete, evidence } = inputSchema.parse(input);
  for (const item of evidence) {
    if (
      item.installationId !== scope.installationId ||
      item.repositoryId !== scope.repositoryId ||
      item.headSha !== scope.headSha
    ) {
      throw new Error('JourneyWise CI evidence scope mismatch.');
    }
  }
  const matches = evidence.filter((item) => item.findingId === finding.id);
  const evidenceLevel = matches.some((item) => item.outcome === 'runtime_verified')
    ? 'runtime_verified'
    : matches.some((item) => item.outcome === 'test_reproduced')
      ? 'test_reproduced'
      : finding.evidenceLevel;
  const notice =
    evidence.length === 0
      ? complete
        ? 'No CI evidence was available.'
        : 'CI evidence availability is unknown.'
      : matches.length === 0
        ? complete
          ? 'CI evidence was available, but none matched this finding.'
          : 'The CI evidence snapshot is incomplete; no match was found in the available records.'
        : 'Matching CI evidence was available.';
  return { evidenceLevel, notice, evidenceRefs: matches.map((item) => item.evidenceRef) };
}

/** Internal head-bound entry point for callers with a trusted finding snapshot.
 * The caller must independently supply the finding head from that snapshot,
 * authorize and normalize records, verify their outcomes and finding links,
 * and establish snapshot completeness. This function does not authenticate
 * those claims or ingest customer CI artifacts. */
export function assessJourneyWiseCi(input: unknown) {
  const { scope, finding, complete, evidence } = headBoundInputSchema.parse(input);
  if (finding.headSha !== scope.headSha) {
    throw new Error('JourneyWise CI finding head mismatch.');
  }
  const result = evaluateJourneyWiseCi({
    scope,
    finding: { id: finding.id, evidenceLevel: finding.evidenceLevel },
    complete,
    evidence,
  });
  return {
    ...result,
    card: result.notice,
    summary: result.notice,
  };
}
