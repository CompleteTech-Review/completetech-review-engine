import { z } from 'zod';
import { assessScaleArchitectEvidence } from './scale-architect-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const identity = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const assertionSchema = z.strictObject({
  scenarioId: identity,
  metricId: identity,
  thresholdId: identity,
});
const findingSchema = z.strictObject({
  id: identity,
  headSha: sha,
  evidenceLevel: z.literal('model_inferred'),
  assertion: assertionSchema,
});
const observationSchema = scopeSchema.extend({
  findingId: identity,
  scenarioId: identity,
  metricId: identity,
  thresholdId: identity.optional(),
  executionVerified: z.boolean(),
  outcomeVerified: z.boolean(),
  runStatus: z.enum(['completed', 'failed', 'aborted']),
  thresholdOutcome: z.enum(['failed', 'passed', 'inconclusive']),
  evidenceRef: z
    .string()
    .max(200)
    .refine((ref) => ref.trim().length > 0),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  observations: z.array(observationSchema).max(1000),
  complete: z.boolean(),
});

/**
 * Adapt sanitized, independently trusted k6 threshold observations to the
 * existing ScaleArchitect evidence assessor. Callers must authenticate CI,
 * authorize scope, verify execution and outcomes, attest finding associations,
 * and establish current-head freshness. This adapter performs no load test and
 * never accepts workload or endpoint fields.
 */
export function assessScaleArchitectStressAssertions(input: unknown) {
  const { scope, finding, observations, complete } = inputSchema.parse(input);
  const expectedKey = JSON.stringify([
    finding.assertion.scenarioId,
    finding.assertion.metricId,
    finding.assertion.thresholdId,
  ]);
  const keys = observations.map((item) =>
    JSON.stringify([item.scenarioId, item.metricId, item.thresholdId ?? null]),
  );
  const exactAssociation = (item: (typeof observations)[number], key: string) =>
    item.findingId === finding.id &&
    item.headSha === scope.headSha &&
    finding.headSha === scope.headSha &&
    item.installationId === scope.installationId &&
    item.repositoryId === scope.repositoryId &&
    key === expectedKey;
  const outcomesByKey = new Map<string, Set<string>>();
  observations.forEach((item, index) => {
    if (
      exactAssociation(item, keys[index]!) &&
      item.executionVerified &&
      item.outcomeVerified &&
      item.runStatus === 'completed'
    ) {
      const outcomes = outcomesByKey.get(keys[index]!) ?? new Set<string>();
      outcomes.add(item.thresholdOutcome);
      outcomesByKey.set(keys[index]!, outcomes);
    }
  });

  const evidence = observations.map((item, index) => {
    const isExactAssociation = exactAssociation(item, keys[index]!);
    const verifiedFailure =
      isExactAssociation &&
      item.executionVerified &&
      item.outcomeVerified &&
      item.runStatus === 'completed' &&
      item.thresholdOutcome === 'failed' &&
      outcomesByKey.get(keys[index]!)?.size === 1;
    return {
      ...scope,
      findingId: verifiedFailure ? finding.id : `${finding.id}\u0000unmatched`,
      tool: 'k6-stress' as const,
      tier: 1 as const,
      outcome: verifiedFailure ? ('reproduced' as const) : ('inconclusive' as const),
      source: 'test' as const,
      evidenceLevel: 'test_reproduced' as const,
      evidenceRef: item.evidenceRef,
    };
  });

  return assessScaleArchitectEvidence({
    scope,
    finding: {
      id: finding.id,
      headSha: finding.headSha,
      evidenceLevel: finding.evidenceLevel,
    },
    complete,
    evidence,
  });
}
