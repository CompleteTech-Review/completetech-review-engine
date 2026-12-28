import { z } from 'zod';

const scopeFields = {
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
};
const scopeSchema = z.strictObject(scopeFields);
const levels = ['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified'] as const;
const findingSchema = z.strictObject({
  id: z.string().min(1).max(200).regex(/\S/),
  headSha: scopeFields.headSha,
  evidenceLevel: z.enum(levels),
});
const evidenceSchema = z.strictObject({
  ...scopeFields,
  findingId: z.string().min(1).max(200).regex(/\S/),
  tier: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  outcome: z.enum(['reproduced', 'not_reproduced']),
});

/**
 * Pure assessment of independently verified correlations, never raw uploader or model claims.
 * The caller must establish authorization, source, outcome and finding correlation from trusted
 * provenance and must supply the admitted installation, repository and head scope.
 */
export function assessTrustKeeperCi(
  scopeInput: unknown,
  findingInput: unknown,
  evidenceInput: unknown,
) {
  const scope = scopeSchema.parse(scopeInput);
  const finding = findingSchema.parse(findingInput);
  if (finding.headSha !== scope.headSha) throw new Error('Finding head does not match scope');
  const evidence = z.array(evidenceSchema).max(10000).parse(evidenceInput);
  const matches = evidence.filter(
    (item) =>
      item.installationId === scope.installationId &&
      item.repositoryId === scope.repositoryId &&
      item.headSha === scope.headSha &&
      item.findingId === finding.id &&
      item.tier > 0 &&
      item.outcome === 'reproduced',
  );
  let rank = levels.indexOf(finding.evidenceLevel);
  for (const item of matches) rank = Math.max(rank, item.source === 'runtime' ? 3 : 2);
  const message =
    matches.length === 0
      ? 'No matching CI evidence reproduced this finding.'
      : 'Matching CI evidence reproduced this finding.';
  return { evidenceLevel: levels[rank]!, card: message, summary: message };
}
