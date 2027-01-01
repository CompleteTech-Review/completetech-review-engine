import { z } from 'zod';
import { assessModelGuardCi } from './model-guard-ci.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const opaqueId = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const directionSchema = z.enum(['higher_is_better', 'lower_is_better']);
const findingSchema = z.strictObject({
  id: opaqueId,
  headSha: sha,
  evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
});
const resultSchema = z.strictObject({
  caseId: opaqueId,
  evaluatorRevision: opaqueId,
  metricId: opaqueId,
  direction: directionSchema,
  threshold: z.number().finite(),
  score: z.number().finite().optional(),
  status: z.enum(['completed', 'error']),
});
const associationSchema = scopeSchema.extend({
  caseId: opaqueId,
  evaluatorRevision: opaqueId,
  metricId: opaqueId,
  direction: directionSchema,
  threshold: z.number().finite(),
  findingId: opaqueId,
  source: z.enum(['test', 'runtime']),
  evidenceRef: opaqueId,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  complete: z.boolean(),
  results: z.array(resultSchema).max(1000),
  associations: z.array(associationSchema).max(1000),
});

type Result = z.infer<typeof resultSchema>;
type Association = z.infer<typeof associationSchema>;

function metricKey(value: Pick<Result, 'caseId' | 'evaluatorRevision' | 'metricId'>): string {
  return JSON.stringify([value.caseId, value.evaluatorRevision, value.metricId]);
}

function observationKey(value: Result): string {
  return JSON.stringify([value.direction, value.threshold, value.score ?? null, value.status]);
}

function bindingKey(value: Association): string {
  return JSON.stringify([
    value.caseId,
    value.evaluatorRevision,
    value.metricId,
    value.direction,
    value.threshold,
    value.findingId,
    value.source,
  ]);
}

/**
 * Converts normalized DeepEval metrics to the existing ModelGuard CI contract.
 * Associations must already be trusted and authorized by the caller. Only an
 * exact case, evaluator revision and metric binding can contribute a verdict;
 * raw evaluator payloads and explanations are rejected by strict schemas.
 */
export function assessModelGuardDeepEvalMetrics(input: unknown) {
  const { scope, finding, complete, results, associations } = inputSchema.parse(input);
  if (finding.headSha !== scope.headSha) throw new Error('ModelGuard metric scope mismatch');
  for (const association of associations) {
    if (
      association.installationId !== scope.installationId ||
      association.repositoryId !== scope.repositoryId ||
      association.headSha !== scope.headSha
    ) {
      throw new Error('ModelGuard metric association scope mismatch');
    }
  }

  const bindingByEvidenceRef = new Map<string, string>();
  for (const association of associations) {
    const binding = bindingKey(association);
    const existing = bindingByEvidenceRef.get(association.evidenceRef);
    if (existing !== undefined && existing !== binding) {
      throw new Error('ModelGuard metric evidence reference conflict');
    }
    bindingByEvidenceRef.set(association.evidenceRef, binding);
  }

  const associationsByMetric = new Map<string, Association[]>();
  for (const association of associations) {
    const key = metricKey(association);
    associationsByMetric.set(key, [...(associationsByMetric.get(key) ?? []), association]);
  }
  const resultsByMetric = new Map<string, Result[]>();
  for (const result of results) {
    const key = metricKey(result);
    resultsByMetric.set(key, [...(resultsByMetric.get(key) ?? []), result]);
  }

  const evidence = [];
  for (const [key, bound] of associationsByMetric) {
    // Multiple associations for one metric are ambiguous, even if their labels match.
    if (bound.length !== 1) continue;
    const association = bound[0]!;
    if (association.findingId !== finding.id) continue;

    const observed = resultsByMetric.get(key) ?? [];
    const distinct = new Map(observed.map((item) => [observationKey(item), item]));
    const result = distinct.size === 1 ? [...distinct.values()][0] : undefined;
    let outcome: 'reproduced' | 'passed' | 'inconclusive' = 'inconclusive';
    if (
      result &&
      result.status === 'completed' &&
      result.score !== undefined &&
      result.direction === association.direction &&
      result.threshold === association.threshold
    ) {
      const failed =
        result.direction === 'higher_is_better'
          ? result.score < result.threshold
          : result.score > result.threshold;
      outcome = failed ? 'reproduced' : 'passed';
    }
    evidence.push({
      ...scope,
      findingId: finding.id,
      tool: 'deepeval' as const,
      tier: 1 as const,
      source: association.source,
      outcome,
      evidenceRef: association.evidenceRef,
    });
  }

  return assessModelGuardCi({ scope, finding, complete, evidence });
}
