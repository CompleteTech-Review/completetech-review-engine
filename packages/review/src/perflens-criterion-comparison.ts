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
const observationSchema = z.strictObject({
  revision: sha,
  group: id,
  function: id,
  inputIdentity: id,
  statistic: id,
  unit: id,
  estimate: z.number().finite(),
  attempt: z.enum(['completed', 'failed']),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id, headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  reviewId: id,
  complete: z.boolean(),
  observations: z.array(observationSchema).max(2000),
  binding: z
    .strictObject({
      tenantId: id,
      installationId: z.number().int().positive().safe(),
      repositoryId: z.number().int().positive().safe(),
      reviewId: id,
      headSha: sha,
      findingId: id,
      baselineRevision: sha,
      group: id,
      function: id,
      inputIdentity: id,
      statistic: id,
      unit: id,
      outcome: z.enum(['regression', 'no-regression', 'noise']),
      evidenceRef: id,
    })
    .optional(),
});

type Observation = z.infer<typeof observationSchema>;
const keyFields = ['group', 'function', 'inputIdentity', 'statistic', 'unit'] as const;
function sameKey(left: Observation, right: Observation): boolean {
  return keyFields.every((key) => left[key] === right[key]);
}

/**
 * Assess synthetic, already normalized Criterion estimates. The caller must
 * authenticate and authorize the scope, establish current-head freshness, and
 * independently verify a finding-specific regression outcome. Estimates never
 * produce that outcome here.
 */
export function assessPerfLensCriterionComparison(input: unknown) {
  const { scope, finding, reviewId, complete, observations, binding } = inputSchema.parse(input);
  if (finding.headSha !== scope.headSha) throw new Error('Criterion comparison head mismatch');
  if (
    binding &&
    (binding.tenantId !== scope.tenantId ||
      binding.installationId !== scope.installationId ||
      binding.repositoryId !== scope.repositoryId ||
      binding.reviewId !== reviewId ||
      binding.headSha !== scope.headSha)
  )
    throw new Error('Criterion comparison binding scope mismatch');
  if (
    observations.some(
      (item) => item.revision !== scope.headSha && item.revision !== binding?.baselineRevision,
    )
  ) {
    throw new Error('Criterion observation revision mismatch');
  }

  const current = observations.filter((item) => item.revision === scope.headSha);
  const failed = observations.some((item) => item.attempt === 'failed');
  const baseline =
    binding && observations.filter((item) => item.revision === binding.baselineRevision);
  const pair =
    binding &&
    baseline &&
    current.find(
      (item) =>
        item.attempt === 'completed' &&
        baseline.some(
          (candidate) =>
            candidate.attempt === 'completed' &&
            sameKey(candidate, item) &&
            keyFields.every((key) => candidate[key] === binding[key]),
        ),
    );
  const matchedBaseline =
    pair && baseline?.find((item) => item.attempt === 'completed' && sameKey(item, pair));
  const bindingMatches = Boolean(
    binding &&
    binding.findingId === finding.id &&
    binding.baselineRevision !== scope.headSha &&
    pair &&
    matchedBaseline &&
    keyFields.every((key) => binding[key] === pair[key]) &&
    binding.unit === matchedBaseline.unit,
  );

  const confirmed = bindingMatches && binding?.outcome === 'regression';
  const level =
    confirmed && EVIDENCE_RANK.test_reproduced > EVIDENCE_RANK[finding.evidenceLevel]
      ? 'test_reproduced'
      : finding.evidenceLevel;
  let message: string;
  if (observations.length === 0) {
    message = complete
      ? 'No CI evidence is available for this review.'
      : 'CI evidence availability is unknown.';
  } else if (failed || !pair || !bindingMatches) {
    message = complete
      ? 'Criterion evidence is incomplete or noncomparable; no regression was verified.'
      : 'Available Criterion records do not establish a comparable regression; the snapshot is incomplete.';
  } else if (binding?.outcome === 'noise') {
    message =
      'The caller classified the Criterion comparison as noise; no regression was verified.';
  } else if (binding?.outcome === 'no-regression') {
    message = 'The caller verified no regression in the comparable Criterion pair.';
  } else {
    message = 'Caller-verified regression evidence supports this finding.';
  }
  if (!complete && observations.length > 0) message += ' The snapshot is incomplete.';

  return {
    evidenceLevel: level,
    evidenceRefs: confirmed ? [binding!.evidenceRef] : [],
    card: message,
    summary: message,
  };
}
