import { assessPerfLensComparison } from './perf-lens-ci.js';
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
const resultSchema = z.strictObject({
  command: z.string(),
  mean: z.number().finite(),
  stddev: z.number().finite(),
  median: z.number().finite(),
  user: z.number().finite(),
  system: z.number().finite(),
  min: z.number().finite(),
  max: z.number().finite(),
  times: z.array(z.number().finite()).min(1),
  exit_codes: z.array(z.number().int()),
});
const runSchema = z.strictObject({
  runId: id,
  revision: sha,
  cases: z
    .array(z.strictObject({ caseId: id, result: resultSchema }))
    .min(1)
    .max(1000),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id,
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  }),
  reviewId: id,
  complete: z.boolean(),
  baseline: runSchema.optional(),
  current: runSchema.optional(),
  binding: z.strictObject({
    baselineRunId: id,
    currentRunId: id,
    baselineRevision: sha,
    metric: id,
    units: id,
    reviewId: id,
    headSha: sha,
    findingId: id,
    outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
    source: z.literal('test'),
    evidenceRef: id,
    origin: z.enum(['action', 'alert', 'check-run']),
    tier: z.union([z.literal(1), z.literal(2)]),
  }),
});

/**
 * Adapt sanitized hyperfine JSON results through caller-trusted run and case
 * associations. Hyperfine's `median` and `times` values are seconds. Commands
 * are validated as input but never copied into the assessment output. The
 * caller remains responsible for authenticating the runs and attesting outcome.
 */
export function assessPerfLensHyperfineResults(input: unknown) {
  const { scope, finding, reviewId, complete, baseline, current, binding } =
    inputSchema.parse(input);
  if (!baseline || !current) {
    return assessPerfLensComparison({
      scope,
      finding,
      reviewId,
      complete: false,
      measurements: {},
      binding: comparisonBinding(binding),
    });
  }

  const baselineCases = uniqueCases(baseline.cases);
  const currentCases = uniqueCases(current.cases);
  const comparable =
    baseline.runId === binding.baselineRunId &&
    current.runId === binding.currentRunId &&
    baseline.revision === binding.baselineRevision &&
    current.revision === scope.headSha &&
    finding.headSha === scope.headSha &&
    binding.reviewId === reviewId &&
    binding.headSha === scope.headSha &&
    binding.findingId === finding.id &&
    binding.metric === 'median-duration' &&
    binding.units === 's' &&
    baselineCases !== undefined &&
    currentCases !== undefined &&
    baselineCases.size === currentCases.size &&
    [...baselineCases.keys()].every((caseId) => currentCases.has(caseId));

  if (comparable) {
    for (const [caseId, baselineResult] of baselineCases) {
      const currentResult = currentCases.get(caseId)!;
      if (
        baselineResult.exit_codes.length !== baselineResult.times.length ||
        currentResult.exit_codes.length !== currentResult.times.length ||
        baselineResult.times.length !== currentResult.times.length ||
        baselineResult.exit_codes.some((code) => code !== 0) ||
        currentResult.exit_codes.some((code) => code !== 0)
      ) {
        return inconclusive(scope, finding, reviewId, complete, binding);
      }
    }
  }

  if (!comparable) return inconclusive(scope, finding, reviewId, complete, binding);

  return assessPerfLensComparison({
    scope,
    finding,
    reviewId,
    complete,
    measurements: {
      baseline: {
        revision: baseline.revision,
        metric: binding.metric,
        units: binding.units,
        value: baselineCases.values().next().value!.median,
      },
      current: {
        revision: current.revision,
        metric: binding.metric,
        units: binding.units,
        value: currentCases.values().next().value!.median,
      },
    },
    binding: comparisonBinding(binding),
  });
}

function uniqueCases(cases: z.infer<typeof runSchema>['cases']) {
  const byId = new Map<string, (typeof cases)[number]['result']>();
  for (const item of cases) {
    if (byId.has(item.caseId)) return undefined;
    byId.set(item.caseId, item.result);
  }
  return byId;
}

function comparisonBinding(binding: z.infer<typeof inputSchema>['binding']) {
  return {
    baselineRevision: binding.baselineRevision,
    metric: binding.metric,
    units: binding.units,
    reviewId: binding.reviewId,
    headSha: binding.headSha,
    findingId: binding.findingId,
    outcome: binding.outcome,
    source: binding.source,
    evidenceRef: binding.evidenceRef,
    tool: 'hyperfine' as const,
    origin: binding.origin,
    tier: binding.tier,
  };
}

function inconclusive(
  scope: z.infer<typeof scopeSchema>,
  finding: z.infer<typeof inputSchema>['finding'],
  reviewId: string,
  complete: boolean,
  binding: z.infer<typeof inputSchema>['binding'],
) {
  return assessPerfLensComparison({
    scope,
    finding,
    reviewId,
    complete,
    measurements: {
      baseline: {
        revision: scope.headSha,
        metric: 'median-duration',
        units: 's',
        value: 0,
      },
      current: {
        revision: scope.headSha,
        metric: 'incomparable',
        units: 's',
        value: 0,
      },
    },
    binding: comparisonBinding(binding),
  });
}
