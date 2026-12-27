import { EVIDENCE_RANK, EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  tenantId: id,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const observationSchema = scopeSchema.extend({
  findingId: id.nullable(),
  tool: z.enum(['toxiproxy', 'chaos-mesh', 'litmus', 'fault-hook-tests']),
  origin: z.enum(['action', 'alert', 'check-run']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  outcome: z.enum(['reproduced', 'verified', 'passed', 'inconclusive']),
  evidenceRef: id,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id, headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  complete: z.boolean(),
  evidence: z.array(observationSchema).max(1000),
});

/** The caller must authorize sources and independently verify scope, freshness,
 * completeness, outcomes and finding correlation. This is not an ingestion boundary. */
export function assessResilienceGuardCi(input: unknown) {
  const { scope, finding, complete, evidence } = inputSchema.parse(input);
  if (
    finding.headSha !== scope.headSha ||
    evidence.some((item) =>
      (['tenantId', 'installationId', 'repositoryId', 'headSha'] as const).some(
        (key) => item[key] !== scope[key],
      ),
    )
  )
    throw new Error('ResilienceGuard CI scope mismatch');

  const matched = complete
    ? evidence.filter(
        (item) =>
          item.findingId === finding.id &&
          ((item.source === 'test' && item.outcome === 'reproduced') ||
            (item.source === 'runtime' && item.outcome === 'verified')),
      )
    : [];
  let evidenceLevel = finding.evidenceLevel;
  for (const item of matched) {
    const candidate = item.source === 'runtime' ? 'runtime_verified' : 'test_reproduced';
    if (EVIDENCE_RANK[candidate] > EVIDENCE_RANK[evidenceLevel]) evidenceLevel = candidate;
  }
  const message = !complete
    ? 'CI evidence availability is unknown because the snapshot is incomplete.'
    : evidence.length === 0
      ? 'No CI evidence is available for this review.'
      : matched.length === 0
        ? 'CI evidence is available, but none supports this finding.'
        : 'Matching CI evidence supports this finding.';
  return {
    evidenceLevel,
    evidenceRefs: [...new Set(matched.map((item) => item.evidenceRef))].sort(),
    card: message,
    summary: message,
  };
}
