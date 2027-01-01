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

function rankEvidenceLevel(finding: z.infer<typeof findingSchema>, strongestMatchRank: number) {
  const currentRank = levels.indexOf(finding.evidenceLevel);
  return levels[Math.max(currentRank, strongestMatchRank)]!;
}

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
  let strongestMatchRank = -1;
  for (const item of matches)
    strongestMatchRank = Math.max(strongestMatchRank, item.source === 'runtime' ? 3 : 2);
  const message =
    matches.length === 0
      ? 'No matching CI evidence reproduced this finding.'
      : 'Matching CI evidence reproduced this finding.';
  return {
    evidenceLevel: rankEvidenceLevel(finding, strongestMatchRank),
    card: message,
    summary: message,
  };
}

const snapshotSchema = z.strictObject({
  scope: scopeSchema,
  findings: z.array(findingSchema).max(1000),
  evidence: z.array(evidenceSchema).max(10000),
  complete: z.boolean(),
});

/**
 * Assess a trusted snapshot. Completeness and provenance are caller assertions;
 * this function only uses observations in the admitted scope and above Tier 0.
 */
export function assessTrustKeeperCiSnapshot(input: unknown) {
  const { scope, findings, evidence, complete } = snapshotSchema.parse(input);
  if (new Set(findings.map((finding) => finding.id)).size !== findings.length)
    throw new Error('Duplicate TrustKeeper finding');
  for (const finding of findings) {
    if (finding.headSha !== scope.headSha) throw new Error('Finding head does not match scope');
  }

  let hasCurrentEvidence = false;
  const strongestReproductionByFinding = new Map<string, number>();
  for (const item of evidence) {
    if (
      item.installationId !== scope.installationId ||
      item.repositoryId !== scope.repositoryId ||
      item.headSha !== scope.headSha ||
      item.tier === 0
    )
      continue;
    hasCurrentEvidence = true;
    if (item.outcome !== 'reproduced') continue;
    const rank = item.source === 'runtime' ? 3 : 2;
    const priorRank = strongestReproductionByFinding.get(item.findingId) ?? -1;
    if (rank > priorRank) strongestReproductionByFinding.set(item.findingId, rank);
  }
  const assessed = findings.map((finding) => {
    const strongestMatchRank = strongestReproductionByFinding.get(finding.id) ?? -1;
    const reproduced = strongestMatchRank >= 0;
    const message = reproduced
      ? 'Matching CI evidence reproduced this finding.'
      : hasCurrentEvidence
        ? 'CI evidence is available, but none reproduces this finding.'
        : complete
          ? 'No CI evidence is available for this review.'
          : 'CI evidence availability is unknown.';
    return {
      id: finding.id,
      evidenceLevel: rankEvidenceLevel(finding, strongestMatchRank),
      card: message,
      summary: message,
    };
  });

  const summary = hasCurrentEvidence
    ? assessed.some((item) => item.card === 'Matching CI evidence reproduced this finding.')
      ? 'Matching CI evidence reproduced one or more findings.'
      : 'CI evidence is available, but none reproduces these findings.'
    : complete
      ? 'No CI evidence is available for this review.'
      : 'CI evidence availability is unknown.';

  return { scope, findings: assessed, summary };
}
