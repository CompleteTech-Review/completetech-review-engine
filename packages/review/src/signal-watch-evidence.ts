import { assignEvidenceLevel } from '@ctr/core';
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
      .max(200)
      .refine((value) => value.trim().length > 0),
    tool: z.enum(['telemetry-integration-tests', 'grafana-comparison', 'prometheus-comparison']),
    tier: z.literal(1),
    origin: z.enum(['action', 'alert', 'check-run']),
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
    id: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => value.trim().length > 0),
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool']),
  }),
  complete: z.boolean(),
  evidence: z.array(evidenceSchema).max(1000),
});
const tenantEvidenceSchema = evidenceSchema.extend({ tenantId: z.string().min(1).max(256) });
const tenantInputSchema = z.strictObject({
  tenantId: z.string().min(1).max(256),
  scope: scopeSchema,
  finding: inputSchema.shape.finding,
  complete: z.boolean(),
  observations: z.array(tenantEvidenceSchema).max(1000),
});

/** Keep tenant identity through collection validation, before projecting it away. */
export function assessSignalWatchEvidenceForTenant(input: unknown) {
  const { tenantId, scope, finding, complete, observations } = tenantInputSchema.parse(input);
  if (observations.some((item) => item.tenantId !== tenantId)) {
    throw new Error('SignalWatch evidence tenant mismatch');
  }
  return assessSignalWatchEvidence({
    scope,
    finding,
    complete,
    evidence: observations.map(({ tenantId: _tenantId, ...item }) => item),
  });
}

/**
 * Assess an already authorized and correlated normalized snapshot. The caller
 * must verify current scope, CI provenance, outcome, finding association and
 * completeness; report fields alone do not establish any of these facts.
 */
export function assessSignalWatchEvidence(input: unknown) {
  const { scope, finding, evidence, complete } = inputSchema.parse(input);
  if (
    finding.headSha !== scope.headSha ||
    evidence.some(
      (item) =>
        item.installationId !== scope.installationId ||
        item.repositoryId !== scope.repositoryId ||
        item.headSha !== scope.headSha,
    )
  ) {
    throw new Error('SignalWatch evidence scope mismatch');
  }
  const matched = evidence.filter(
    (item) => item.findingId === finding.id && item.outcome === 'reproduced',
  );
  const evidenceLevel = matched.some((item) => item.evidenceLevel === 'runtime_verified')
    ? 'runtime_verified'
    : matched.length > 0
      ? 'test_reproduced'
      : finding.evidenceLevel;
  const message =
    (evidence.length === 0
      ? complete
        ? 'No CI evidence is available for this review.'
        : 'CI evidence availability is unknown.'
      : matched.length === 0
        ? complete
          ? 'CI evidence is available, but none reproduces this finding.'
          : 'No result in the available records reproduces this finding.'
        : 'Matching CI evidence supports this finding.') +
    (complete ? '' : ' The snapshot is incomplete.');
  return {
    evidenceLevel,
    evidenceRefs: [...new Set(matched.map((item) => item.evidenceRef))].sort(),
    card: message,
    summary: message,
  };
}
