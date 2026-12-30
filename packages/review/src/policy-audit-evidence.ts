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
    kind: z.enum(['ci-sbom-report', 'ci-license-report']),
    // Tier 2 can also carry trusted normalized specialist evidence.
    tier: z.union([z.literal(1), z.literal(2)]),
    outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
    source: z.enum(['test', 'runtime']),
    evidenceLevel: z.enum(['test_reproduced', 'runtime_verified']),
    evidenceRef: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => value.trim().length > 0),
  })
  .refine((item) => item.evidenceLevel === assignEvidenceLevel(item.source));
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: z.string().min(1).regex(/\S/),
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool']),
  }),
  complete: z.boolean(),
  additionalCiEvidenceAvailable: z.boolean(),
  evidence: z.array(evidenceSchema).max(1000),
});

/**
 * Offline assessment of a trusted, normalized snapshot. The caller must authorize
 * the scope, verify execution and independently establish each finding association.
 * This function does not authenticate reports or establish snapshot completeness.
 */
export function assessPolicyAuditEvidence(input: unknown) {
  const parsed = inputSchema.parse(input);
  return assessParsedEvidence(parsed);
}

function assessParsedEvidence(parsed: z.infer<typeof inputSchema>) {
  const { scope, finding, evidence, complete, additionalCiEvidenceAvailable } = parsed;
  if (
    finding.headSha !== scope.headSha ||
    evidence.some(
      (item) =>
        item.installationId !== scope.installationId ||
        item.repositoryId !== scope.repositoryId ||
        item.headSha !== scope.headSha,
    )
  )
    throw new Error('PolicyAudit evidence scope mismatch');
  const matched = evidence.filter(
    (item) => item.findingId === finding.id && item.outcome === 'reproduced',
  );
  const level = matched.some((item) => item.evidenceLevel === 'runtime_verified')
    ? 'runtime_verified'
    : matched.length > 0
      ? 'test_reproduced'
      : finding.evidenceLevel;
  const message =
    (evidence.length === 0 && !additionalCiEvidenceAvailable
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

const snapshotSchema = inputSchema.omit({ finding: true }).extend({
  findings: z.array(inputSchema.shape.finding).max(1000),
});

/**
 * Assess one caller-verified, complete or explicitly incomplete review snapshot.
 * This does not authenticate the caller or establish report provenance, associations,
 * completeness, or the current head. No evidence is persisted or published here.
 */
export function assessPolicyAuditSnapshot(input: unknown) {
  const parsed = snapshotSchema.parse(input);
  const { scope, findings, evidence, complete, additionalCiEvidenceAvailable } = parsed;
  if (new Set(findings.map((finding) => finding.id)).size !== findings.length)
    throw new Error('Duplicate PolicyAudit finding');
  // Validate the scope of every evidence record even when there are no findings.
  const availability = assessParsedEvidence({
    scope,
    finding: { id: '\u0000', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
    evidence,
    complete,
    additionalCiEvidenceAvailable,
  });
  const assessed = findings.map((finding) => ({
    id: finding.id,
    ...assessParsedEvidence({ scope, finding, evidence, complete, additionalCiEvidenceAvailable }),
  }));
  return {
    scope,
    findings: assessed,
    summary:
      evidence.length > 0 || additionalCiEvidenceAvailable
        ? `CI evidence is available for this review.${complete ? '' : ' The snapshot is incomplete.'}`
        : availability.summary,
  };
}
