import { z } from 'zod';
import { evaluateCostWiseCi } from './cost-wise-ci.js';

const Id = z.string().min(1).max(200).regex(/\S/u);
const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const Period = z.strictObject({
  start: z.string().datetime({ offset: true }),
  end: z.string().datetime({ offset: true }),
});
const Input = z.strictObject({
  scope: Scope,
  complete: z.literal(true),
  findings: z
    .array(
      Scope.extend({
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
  observations: z
    .array(
      Scope.extend({
        id: Id,
        tool: z.enum(['opencost', 'resource-profiler']),
        measurementScope: Id,
        period: Period,
        unit: Id,
        value: z.number().finite().nonnegative(),
        findingId: Id.nullable(),
        reviewedRevision: z.string().regex(/^[a-f0-9]{40}$/u),
        outcome: z.enum(['confirmed', 'not-confirmed', 'inconclusive']),
      }),
    )
    .max(2000),
});

/**
 * Evaluates sanitized local aggregate observations after the caller has authenticated
 * the scope and independently attested each outcome and finding association.
 */
export function evaluateCostWiseAggregateBinding(input: z.input<typeof Input>) {
  const snapshot = Input.parse(input);
  const sameScope = (candidate: z.infer<typeof Scope>) =>
    candidate.installationId === snapshot.scope.installationId &&
    candidate.repositoryId === snapshot.scope.repositoryId &&
    candidate.headSha === snapshot.scope.headSha;

  if (snapshot.findings.some((finding) => !sameScope(finding)))
    throw new TypeError('Finding scope mismatch');
  if (snapshot.observations.some((observation) => !sameScope(observation)))
    throw new TypeError('Measurement scope mismatch');
  if (
    snapshot.observations.some(
      (observation) => observation.reviewedRevision !== snapshot.scope.headSha,
    )
  )
    throw new TypeError('Measurement revision mismatch');
  if (
    snapshot.observations.some(
      (observation) => Date.parse(observation.period.start) >= Date.parse(observation.period.end),
    )
  )
    throw new TypeError('Measurement period must have positive duration');

  const measurementGroups = new Map<string, { period: string; unit: string }>();
  for (const observation of snapshot.observations) {
    const key = `${observation.tool}\u0000${observation.measurementScope}`;
    const period = `${Date.parse(observation.period.start)}:${Date.parse(observation.period.end)}`;
    const prior = measurementGroups.get(key);
    if (prior && (prior.period !== period || prior.unit !== observation.unit))
      throw new TypeError('Measurements in one scope must use the same period and unit');
    measurementGroups.set(key, { period, unit: observation.unit });
  }

  const findingIds = new Set(snapshot.findings.map(({ id }) => id));
  const observationIds = new Set(snapshot.observations.map(({ id }) => id));
  if (
    findingIds.size !== snapshot.findings.length ||
    observationIds.size !== snapshot.observations.length
  )
    throw new TypeError('Duplicate finding or evidence ID');

  return evaluateCostWiseCi({
    scope: snapshot.scope,
    complete: true,
    findings: snapshot.findings.map(({ id, evidenceLevel }) => ({ id, evidenceLevel })),
    evidence: snapshot.observations.map((observation) => ({
      ...snapshot.scope,
      id: observation.id,
      tool: observation.tool,
      tier: observation.tool === 'opencost' ? 1 : 2,
      origin: 'action',
      source: observation.tool === 'opencost' ? 'test' : 'runtime',
      outcome: observation.outcome,
      matchedFindingId:
        observation.findingId !== null && findingIds.has(observation.findingId)
          ? observation.findingId
          : null,
    })),
  });
}
