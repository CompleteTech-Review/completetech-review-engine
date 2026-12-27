import { EVIDENCE_RANK, EvidenceLevelSchema, assignEvidenceLevel } from '@ctr/core';
import { z } from 'zod';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const evidenceSchema = scopeSchema
  .extend({
    findingId: z
      .string()
      .min(1)
      .max(512)
      .refine((id) => id.trim().length > 0),
    tool: z.enum([
      'playwright-browser-projects',
      'actions-matrix-builds',
      'emulators',
      'browserstack',
      'sauce-labs',
    ]),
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
    id: z
      .string()
      .min(1)
      .max(512)
      .refine((id) => id.trim().length > 0),
    headSha: sha,
    evidenceLevel: EvidenceLevelSchema,
  }),
  complete: z.boolean(),
  evidence: z.array(evidenceSchema).max(1000),
});

/** Offline projection. The caller must authorize the scope, verify provenance,
 * current head, execution and finding associations, and establish completeness. */
export function assessPlatformScoutEvidence(input: unknown) {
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
    throw new Error('PlatformScout evidence scope mismatch');
  }
  const matched = evidence.filter(
    (item) => item.findingId === finding.id && item.outcome === 'reproduced',
  );
  let level = finding.evidenceLevel;
  for (const item of matched) {
    if (EVIDENCE_RANK[item.evidenceLevel] > EVIDENCE_RANK[level]) level = item.evidenceLevel;
  }
  const message =
    (evidence.length === 0
      ? complete
        ? 'No CI evidence is available for this review.'
        : 'CI evidence availability is unknown.'
      : matched.length === 0
        ? complete
          ? 'CI evidence is available, but none reproduces this finding.'
          : 'No result in this incomplete snapshot reproduces the finding. Other evidence may exist.'
        : 'Matching CI evidence supports this finding.') +
    (complete ? '' : ' The snapshot is incomplete.');
  return {
    evidenceLevel: level,
    evidenceRefs: [...new Set(matched.map((item) => item.evidenceRef))].sort(),
    card: message,
    summary: message,
  };
}
