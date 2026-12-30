import { createHash } from 'node:crypto';
import { evaluateCostWiseCi } from './cost-wise-ci.js';
import { z } from 'zod';

const Id = z.string().min(1).max(200).regex(/\S/u);
const Sha = z.string().regex(/^[a-f0-9]{40}$/u);
const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: Sha,
});
const Comparison = z.strictObject({
  id: Id,
  workload: Id,
  scenario: Id,
  metric: Id,
  units: Id,
  baselineRevision: Sha.nullable(),
  currentRevision: Sha,
  baselineValue: z.number().finite().nullable(),
  currentValue: z.number().finite(),
  baselineWorkloadSize: z.number().finite().nonnegative().nullable(),
  currentWorkloadSize: z.number().finite().nonnegative(),
  sampleIds: z.array(Id).min(1).max(500),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
});
const Association = z.strictObject({
  reviewId: Id,
  findingId: Id,
  comparisonId: Id,
  workload: Id,
  scenario: Id,
  metric: Id,
  units: Id,
  baselineRevision: Sha,
  currentRevision: Sha,
  verified: z.boolean(),
  outcome: z.enum(['confirmed', 'not-confirmed', 'inconclusive']),
});
const Input = z.strictObject({
  scope: Scope,
  review: z.strictObject({
    id: Id,
    repositoryId: z.number().int().positive().safe(),
    headSha: Sha,
    trusted: z.literal(true),
    complete: z.boolean(),
  }),
  findings: z
    .array(
      z.strictObject({
        id: Id,
        evidenceLevel: z.enum([
          'model_inferred',
          'static_tool',
          'test_reproduced',
          'runtime_verified',
        ]),
      }),
    )
    .max(1000),
  comparisons: z.array(Comparison).max(2000),
  associations: z.array(Association).max(2000),
});

/**
 * Converts caller-authenticated profiler comparisons and review associations to
 * CostWise observations. The trusted marker is an input contract, not an
 * authentication mechanism; callers must establish it before this function.
 */
export function evaluateCostWiseProfilerComparison(input: unknown) {
  const snapshot = Input.parse(input);
  if (
    snapshot.review.repositoryId !== snapshot.scope.repositoryId ||
    snapshot.review.headSha !== snapshot.scope.headSha
  )
    throw new TypeError('Profiler review scope mismatch');

  const findingIds = new Set(snapshot.findings.map(({ id }) => id));
  const comparisonIds = new Set(snapshot.comparisons.map(({ id }) => id));
  if (
    findingIds.size !== snapshot.findings.length ||
    comparisonIds.size !== snapshot.comparisons.length
  )
    throw new TypeError('Duplicate finding or comparison ID');
  const sampleIds = new Set<string>();
  for (const comparison of snapshot.comparisons) {
    for (const sampleId of comparison.sampleIds) {
      if (sampleIds.has(sampleId)) throw new TypeError('Duplicate sample identity');
      sampleIds.add(sampleId);
    }
  }

  if (!snapshot.review.complete) {
    const findings = snapshot.findings.map((finding) => ({
      id: finding.id,
      evidenceLevel: finding.evidenceLevel,
      card: 'CI evidence availability is unknown because the review snapshot is incomplete.',
    }));
    return {
      findings,
      summary: 'CI evidence availability is unknown because the review snapshot is incomplete.',
    };
  }

  const comparisons = new Map(
    snapshot.comparisons.map((comparison) => [comparison.id, comparison]),
  );
  const evidence = snapshot.associations.flatMap((association) => {
    const comparison = comparisons.get(association.comparisonId);
    if (
      !comparison ||
      !findingIds.has(association.findingId) ||
      association.reviewId !== snapshot.review.id ||
      association.workload !== comparison.workload ||
      association.scenario !== comparison.scenario ||
      association.metric !== comparison.metric ||
      association.units !== comparison.units ||
      association.baselineRevision !== comparison.baselineRevision ||
      association.currentRevision !== comparison.currentRevision ||
      comparison.baselineRevision === null ||
      comparison.baselineValue === null ||
      comparison.baselineWorkloadSize === null ||
      comparison.currentRevision !== snapshot.scope.headSha ||
      comparison.baselineRevision === comparison.currentRevision ||
      comparison.baselineWorkloadSize !== comparison.currentWorkloadSize
    )
      return [];

    return [
      {
        ...snapshot.scope,
        id: `profiler:${createHash('sha256')
          .update(JSON.stringify([comparison.id, association.findingId]))
          .digest('hex')}`,
        tool: 'resource-profiler' as const,
        tier: comparison.tier,
        origin: 'check-run' as const,
        source: comparison.source,
        outcome:
          association.verified && association.outcome === 'confirmed'
            ? ('confirmed' as const)
            : association.outcome === 'not-confirmed'
              ? ('not-confirmed' as const)
              : ('inconclusive' as const),
        matchedFindingId: association.findingId,
      },
    ];
  });
  return evaluateCostWiseCi({
    scope: snapshot.scope,
    complete: true,
    findings: snapshot.findings,
    evidence,
  });
}
