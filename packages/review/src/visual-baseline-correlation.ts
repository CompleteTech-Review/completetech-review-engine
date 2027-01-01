import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import { assessVisualGuardEvidence } from './visualguard-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const name = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const viewportSchema = z.strictObject({
  width: z.number().int().positive().safe(),
  height: z.number().int().positive().safe(),
  deviceScaleFactor: z.number().finite().positive(),
});
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const baselineSchema = z.strictObject({
  scope: scopeSchema,
  revision: sha,
  story: name,
  viewport: viewportSchema,
});
const comparisonSchema = z.strictObject({
  id: name,
  scope: scopeSchema,
  headSha: sha,
  baselineRevision: sha,
  story: name,
  viewport: viewportSchema,
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
});
const associationSchema = z.strictObject({
  comparisonId: name,
  scope: scopeSchema,
  headSha: sha,
  story: name,
  viewport: viewportSchema,
  findingFingerprint: name,
  confirmed: z.boolean(),
});
const executionSchema = z.strictObject({
  comparisonId: name,
  scope: scopeSchema,
  headSha: sha,
  story: name,
  viewport: viewportSchema,
  baselineRevision: sha,
  trusted: z.boolean(),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ fingerprint: name, headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  complete: z.boolean(),
  baseline: baselineSchema,
  comparisons: z.array(comparisonSchema).max(1000),
  associations: z.array(associationSchema).max(1000),
  executions: z.array(executionSchema).max(1000),
});

type Scope = z.infer<typeof scopeSchema>;
type Viewport = z.infer<typeof viewportSchema>;

function sameScope(left: Scope, right: Scope): boolean {
  return (
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha
  );
}

function sameViewport(left: Viewport, right: Viewport): boolean {
  return (
    left.width === right.width &&
    left.height === right.height &&
    left.deviceScaleFactor === right.deviceScaleFactor
  );
}

/**
 * Correlate normalized visual comparisons against an independently selected baseline.
 * The caller must supply separately trusted CI execution and independently confirmed
 * finding association records. This function performs no I/O and accepts no image data.
 */
export function assessVisualBaselineCorrelation(input: unknown) {
  const parsed = inputSchema.parse(input);
  const { scope, finding, complete, baseline, comparisons, associations, executions } = parsed;
  if (
    finding.headSha !== scope.headSha ||
    !sameScope(baseline.scope, scope) ||
    comparisons.some((item) => !sameScope(item.scope, scope)) ||
    associations.some((item) => !sameScope(item.scope, scope)) ||
    executions.some((item) => !sameScope(item.scope, scope))
  ) {
    throw new Error('Visual baseline correlation scope mismatch');
  }

  const evidence = comparisons.flatMap((comparison) => {
    const matchesRun =
      comparison.headSha === scope.headSha &&
      comparison.baselineRevision === baseline.revision &&
      comparison.story === baseline.story &&
      sameViewport(comparison.viewport, baseline.viewport);
    const association = associations.find(
      (item) =>
        item.comparisonId === comparison.id &&
        sameScope(item.scope, scope) &&
        item.headSha === scope.headSha &&
        item.story === comparison.story &&
        sameViewport(item.viewport, comparison.viewport) &&
        item.findingFingerprint === finding.fingerprint &&
        item.confirmed,
    );
    const execution = executions.find(
      (item) =>
        item.comparisonId === comparison.id &&
        sameScope(item.scope, scope) &&
        item.headSha === comparison.headSha &&
        item.story === comparison.story &&
        sameViewport(item.viewport, comparison.viewport) &&
        item.baselineRevision === comparison.baselineRevision &&
        item.trusted,
    );
    if (!matchesRun || execution === undefined) return [];
    return [
      {
        headSha: comparison.headSha,
        fingerprint: association?.findingFingerprint ?? '',
        ciOrigin: true,
        tier: execution.tier,
        source: execution.source,
        evidenceLevel: execution.source === 'runtime' ? 'runtime_verified' : 'test_reproduced',
        outcome: association === undefined ? 'passed' : comparison.outcome,
      },
    ];
  });

  const assessment = assessVisualGuardEvidence(
    [
      {
        headSha: finding.headSha,
        fingerprint: finding.fingerprint,
        evidenceLevel: finding.evidenceLevel,
      },
    ],
    { currentHeadSha: scope.headSha, complete, evidence },
  );
  const projection = assessment.findings[0];
  if (!projection) throw new Error('Visual baseline finding projection missing');
  return {
    availability: assessment.availability,
    evidenceLevel: projection.evidenceLevel,
    card: assessment.card,
    summary: assessment.summary,
    finding: {
      evidenceLevel: projection.evidenceLevel,
      card: projection.card,
      summary: projection.summary,
    },
  };
}
