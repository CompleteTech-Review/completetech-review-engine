import { EVIDENCE_RANK, EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const scopeSchema = z.strictObject({
  tenantId: id,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const evidenceSchema = scopeSchema.extend({
  findingId: id,
  tool: z.enum(['k6', 'lighthouse-ci', 'hyperfine', 'criterion-rs', 'jmh', 'profiler']),
  origin: z.enum(['action', 'alert', 'check-run']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
  evidenceRef: id,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id, headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  complete: z.boolean(),
  evidence: z.array(evidenceSchema).max(1000),
});
const comparisonSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id, headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  reviewId: id,
  complete: z.boolean(),
  measurements: z.strictObject({
    baseline: z
      .strictObject({ revision: sha, metric: id, units: id, value: z.number().finite() })
      .optional(),
    current: z
      .strictObject({ revision: sha, metric: id, units: id, value: z.number().finite() })
      .optional(),
  }),
  binding: z.strictObject({
    baselineRevision: sha,
    metric: id,
    units: id,
    reviewId: id,
    headSha: sha,
    findingId: id,
    outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
    source: z.enum(['test', 'runtime']),
    evidenceRef: id,
    tool: z.enum(['k6', 'lighthouse-ci', 'hyperfine', 'criterion-rs', 'jmh', 'profiler']),
    origin: z.enum(['action', 'alert', 'check-run']),
    tier: z.union([z.literal(1), z.literal(2)]),
  }),
});

/**
 * Assess a trusted normalized snapshot. The caller authorizes the review scope,
 * verifies CI origin, tool execution, tier, outcome and finding correlation, and
 * establishes freshness and completeness. Report-supplied identities alone are
 * not proof. This function does not ingest, authenticate or publish evidence.
 */
export function assessPerfLensCi(input: unknown) {
  const { scope, finding, evidence, complete } = inputSchema.parse(input);
  if (
    finding.headSha !== scope.headSha ||
    evidence.some((item) =>
      (['tenantId', 'installationId', 'repositoryId', 'headSha'] as const).some(
        (key) => item[key] !== scope[key],
      ),
    )
  )
    throw new Error('PerfLens CI scope mismatch');

  const matched = evidence.filter(
    (item) => item.findingId === finding.id && item.outcome === 'reproduced',
  );
  let level = finding.evidenceLevel;
  for (const item of matched) {
    const candidate = item.source === 'runtime' ? 'runtime_verified' : 'test_reproduced';
    if (EVIDENCE_RANK[candidate] > EVIDENCE_RANK[level]) level = candidate;
  }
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
    evidenceLevel: level,
    evidenceRefs: [...new Set(matched.map((item) => item.evidenceRef))].sort(),
    card: message,
    summary: message,
  };
}

/**
 * Adapt one synthetic normalized measurement pair into the existing CI ranking
 * path. The caller supplies a separately trusted binding; this function checks
 * that it identifies the exact baseline, metric, units, review, head and finding.
 * Values are intentionally not compared here: the bound outcome is the trusted
 * comparison result, and no threshold or unit conversion is implied.
 */
export function assessPerfLensComparison(input: unknown) {
  const { scope, finding, reviewId, complete, measurements, binding } =
    comparisonSchema.parse(input);
  if (!measurements.baseline || !measurements.current) {
    return assessPerfLensCi({ scope, finding, complete: false, evidence: [] });
  }
  if (
    finding.headSha !== scope.headSha ||
    measurements.current.revision !== scope.headSha ||
    measurements.baseline.revision !== binding.baselineRevision ||
    measurements.baseline.metric !== measurements.current.metric ||
    measurements.baseline.units !== measurements.current.units ||
    binding.metric !== measurements.baseline.metric ||
    binding.units !== measurements.baseline.units ||
    binding.reviewId !== reviewId ||
    binding.headSha !== scope.headSha ||
    binding.findingId !== finding.id
  ) {
    return assessPerfLensCi({
      scope,
      finding,
      complete,
      evidence: [
        {
          ...scope,
          findingId: finding.id,
          tool: binding.tool,
          origin: binding.origin,
          tier: binding.tier,
          source: binding.source,
          outcome: 'inconclusive',
          evidenceRef: binding.evidenceRef,
        },
      ],
    });
  }

  return assessPerfLensCi({
    scope,
    finding,
    complete,
    evidence: [
      {
        ...scope,
        findingId: finding.id,
        tool: binding.tool,
        origin: binding.origin,
        tier: binding.tier,
        source: binding.source,
        outcome: binding.outcome,
        evidenceRef: binding.evidenceRef,
      },
    ],
  });
}
