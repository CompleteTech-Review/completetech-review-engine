import { EVIDENCE_RANK, EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';

const scopeSchema = z.object({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
});
const itemSchema = scopeSchema
  .extend({
    fingerprint: z.string().min(1).max(512).regex(/\S/u),
    tier: z.union([z.literal(1), z.literal(2)]),
    source: z.enum(['test', 'runtime']),
    reproduced: z.boolean(),
  })
  .strict();
const snapshotSchema = z
  .object({
    scope: scopeSchema.strict(),
    complete: z.boolean(),
    evidence: z.array(itemSchema).max(2000),
  })
  .strict();
const findingSchema = z
  .object({
    fingerprint: z.string().min(1).max(512).regex(/\S/u),
    headSha: z.string().regex(/^[0-9a-f]{40}$/),
    evidenceLevel: EvidenceLevelSchema,
  })
  .strict();

type Snapshot = z.input<typeof snapshotSchema>;
type Finding = z.input<typeof findingSchema>;
type Scope = z.input<typeof scopeSchema>;

/**
 * Offline projection over a trusted, consistent CI snapshot. The caller must authorize
 * each source, provide the trusted review run's scope, and establish both the
 * evidence scope and its explicit finding correlation from
 * verified evidence. A report's own fingerprint or a matching path is not proof.
 * This function does not ingest reports, verify provenance, or publish results.
 */
export function evaluatePipelineGuardEvidence(
  snapshot: Snapshot,
  finding: Finding,
  reviewScope: Scope,
): {
  readonly evidenceLevel: Finding['evidenceLevel'];
  readonly ciEvidence: 'available' | 'none' | 'unknown';
} {
  const checked = snapshotSchema.parse(snapshot);
  const target = findingSchema.parse(finding);
  const review = scopeSchema.strict().parse(reviewScope);
  const { scope } = checked;
  if (
    review.installationId !== scope.installationId ||
    review.repositoryId !== scope.repositoryId ||
    review.headSha !== scope.headSha ||
    target.headSha !== scope.headSha ||
    checked.evidence.some(
      (item) =>
        item.installationId !== scope.installationId ||
        item.repositoryId !== scope.repositoryId ||
        item.headSha !== scope.headSha,
    )
  )
    throw new Error('CI evidence scope mismatch');
  if (!checked.complete) return { evidenceLevel: target.evidenceLevel, ciEvidence: 'unknown' };
  let level = target.evidenceLevel;
  for (const item of checked.evidence) {
    if (item.fingerprint !== target.fingerprint || !item.reproduced) continue;
    const candidate = item.source === 'runtime' ? 'runtime_verified' : 'test_reproduced';
    if (EVIDENCE_RANK[candidate] > EVIDENCE_RANK[level]) level = candidate;
  }
  return { evidenceLevel: level, ciEvidence: checked.evidence.length ? 'available' : 'none' };
}

/** Shared wording for a card or summary using the same complete snapshot. */
export function pipelineGuardCiEvidenceText(status: 'available' | 'none' | 'unknown'): string {
  switch (status) {
    case 'available':
      return 'CI evidence is available.';
    case 'none':
      return 'No CI evidence is available.';
    case 'unknown':
      return 'CI evidence availability is unknown.';
  }
}
