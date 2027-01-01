import { assessPerfLensCi } from './perf-lens-ci.js';
import { z } from 'zod';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const tagsSchema = z.record(id, id).default({});
const scopeSchema = z.strictObject({
  tenantId: id,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const identitySchema = z.strictObject({
  scenario: id,
  metric: id,
  tags: tagsSchema,
  statistic: id,
  thresholdId: id,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  summaryScope: scopeSchema,
  finding: z.strictObject({
    id,
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
    k6: identitySchema,
  }),
  complete: z.boolean(),
  run: z.strictObject({
    status: z.enum(['completed', 'aborted']),
    processExitCode: z.number().int().safe().optional(),
  }),
  thresholds: z
    .array(
      z.strictObject({
        ...identitySchema.shape,
        outcome: z.enum(['passed', 'failed']),
        sampleCount: z.number().int().nonnegative().safe().optional(),
        minSamples: z.number().int().positive().safe(),
      }),
    )
    .max(1000),
});

function sameTags(left: Record<string, string>, right: Record<string, string>) {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key])
  );
}

function matches(
  threshold: z.infer<typeof identitySchema>,
  finding: z.infer<typeof identitySchema>,
) {
  return (
    threshold.scenario === finding.scenario &&
    threshold.metric === finding.metric &&
    sameTags(threshold.tags, finding.tags) &&
    threshold.statistic === finding.statistic &&
    threshold.thresholdId === finding.thresholdId
  );
}

/**
 * Adapt a caller-verified, normalized k6 summary into the existing PerfLens CI
 * assessment. The caller is responsible for authorizing and authenticating the
 * summary and its scope. Only one exact, adequately sampled failed threshold
 * can be reproduced; process exit status is intentionally not evidence.
 */
export function assessPerfLensK6Thresholds(input: unknown) {
  const { scope, summaryScope, finding, complete, run, thresholds } = inputSchema.parse(input);
  if (
    finding.headSha !== scope.headSha ||
    (['tenantId', 'installationId', 'repositoryId', 'headSha'] as const).some(
      (key) => summaryScope[key] !== scope[key],
    )
  )
    throw new Error('PerfLens CI scope mismatch');

  if (run.status === 'aborted') {
    return assessPerfLensCi({
      scope,
      finding: { id: finding.id, headSha: finding.headSha, evidenceLevel: finding.evidenceLevel },
      complete: false,
      evidence: [],
    });
  }

  const matched = thresholds.filter((threshold) => matches(threshold, finding.k6));
  const hasConflict = new Set(matched.map((threshold) => threshold.outcome)).size > 1;
  const candidate = matched.length === 1 ? matched[0] : undefined;
  const breach =
    candidate !== undefined &&
    !hasConflict &&
    candidate.outcome === 'failed' &&
    candidate.sampleCount !== undefined &&
    candidate.sampleCount >= candidate.minSamples;

  return assessPerfLensCi({
    scope,
    finding: { id: finding.id, headSha: finding.headSha, evidenceLevel: finding.evidenceLevel },
    complete,
    evidence: breach
      ? [
          {
            ...scope,
            findingId: finding.id,
            tool: 'k6',
            origin: 'action',
            tier: 1,
            source: 'test',
            outcome: 'reproduced',
            evidenceRef: 'k6-threshold-breach',
          },
        ]
      : [],
  });
}
