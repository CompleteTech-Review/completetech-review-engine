import { z } from 'zod';
import { assessScaleArchitectStressAssertions } from './scale-stress-assertions.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const identity = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const assertionSchema = z.strictObject({
  scenarioId: identity,
  metricId: identity,
  thresholdId: identity,
});
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const findingSchema = z.strictObject({
  id: identity,
  headSha: sha,
  evidenceLevel: z.literal('model_inferred'),
  assertion: assertionSchema,
});
const observationSchema = z.strictObject({
  runId: identity,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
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
  selection: z.strictObject({
    runId: identity,
    findingId: identity,
    headSha: sha,
    assertion: assertionSchema,
  }),
  observations: z.array(observationSchema).max(1000),
  complete: z.boolean(),
});

/**
 * Assess only observations from the explicitly selected CI run. The caller
 * must authenticate CI, authorize scope, establish current-head freshness,
 * and attest finding associations. This is an offline projection and performs
 * no load generation.
 */
export function assessScaleArchitectStressRunSelection(input: unknown) {
  const parsed = inputSchema.parse(input);
  const { scope, finding, selection, observations, complete } = parsed;
  if (
    selection.findingId !== finding.id ||
    selection.headSha !== scope.headSha ||
    finding.headSha !== scope.headSha ||
    JSON.stringify(selection.assertion) !== JSON.stringify(finding.assertion)
  ) {
    throw new Error('ScaleArchitect stress run selection scope mismatch');
  }

  const selectedObservations = observations
    .filter((item) => item.runId === selection.runId)
    .map(({ runId: _runId, ...item }) => item);

  return assessScaleArchitectStressAssertions({
    scope,
    finding,
    observations: selectedObservations,
    complete,
  });
}
