import { z } from 'zod';
import { evaluateCostWiseCi } from './cost-wise-ci.js';

const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const Id = z.string().min(1).max(200).regex(/\S/u);
const ResourceWindow = z.strictObject({
  cluster: Id,
  namespace: Id,
  workload: Id,
  windowStart: z.iso.datetime(),
  windowEnd: z.iso.datetime(),
  costUnit: Id,
});
const Input = z.strictObject({
  scope: Scope,
  complete: z.literal(true),
  findings: z
    .array(
      z.strictObject({
        installationId: Scope.shape.installationId,
        repositoryId: Scope.shape.repositoryId,
        headSha: Scope.shape.headSha,
        id: Id,
        evidenceLevel: z.enum([
          'model_inferred',
          'static_tool',
          'test_reproduced',
          'runtime_verified',
        ]),
        ...ResourceWindow.shape,
        source: z.enum(['test', 'runtime']),
        outcome: z.enum(['confirmed', 'not-confirmed', 'inconclusive']),
      }),
    )
    .max(1000),
  observations: z.array(z.strictObject({ id: Id, ...ResourceWindow.shape })).max(2000),
});

function validBounds(windowStart: string, windowEnd: string): boolean {
  return Date.parse(windowStart) < Date.parse(windowEnd);
}

function sameWindow(
  observation: z.infer<typeof ResourceWindow>,
  finding: z.infer<typeof ResourceWindow>,
): boolean {
  return (
    observation.cluster === finding.cluster &&
    observation.namespace === finding.namespace &&
    observation.workload === finding.workload &&
    Date.parse(observation.windowStart) === Date.parse(finding.windowStart) &&
    Date.parse(observation.windowEnd) === Date.parse(finding.windowEnd) &&
    observation.costUnit === finding.costUnit
  );
}

/**
 * Correlates normalized OpenCost allocations with caller-verified CostWise comparisons.
 * Scope verification and comparison outcomes are caller responsibilities; no raw amount is
 * accepted or evaluated here.
 */
export function evaluateCostWiseAllocationWindows(input: z.input<typeof Input>) {
  const parsed = Input.safeParse(input);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new TypeError(
      `Invalid CostWise allocation comparison input${fields ? ` (${fields})` : ''}`,
    );
  }
  const snapshot = parsed.data;
  const findingIds = new Set(snapshot.findings.map(({ id }) => id));
  const observationIds = new Set(snapshot.observations.map(({ id }) => id));
  if (
    findingIds.size !== snapshot.findings.length ||
    observationIds.size !== snapshot.observations.length
  )
    throw new TypeError('Duplicate finding or observation ID');

  for (const finding of snapshot.findings) {
    if (
      finding.installationId !== snapshot.scope.installationId ||
      finding.repositoryId !== snapshot.scope.repositoryId ||
      finding.headSha !== snapshot.scope.headSha
    )
      throw new TypeError('Allocation comparison scope mismatch');
    if (!validBounds(finding.windowStart, finding.windowEnd))
      throw new TypeError('Invalid allocation window');
  }
  for (const observation of snapshot.observations) {
    if (!validBounds(observation.windowStart, observation.windowEnd))
      throw new TypeError('Invalid allocation window');
  }

  const evidence = snapshot.observations.map((observation) => {
    const match = snapshot.findings.find((finding) => sameWindow(observation, finding));
    return {
      ...snapshot.scope,
      id: observation.id,
      tool: 'opencost' as const,
      tier: 1 as const,
      origin: 'action' as const,
      source: match?.source ?? ('test' as const),
      outcome: match?.outcome ?? ('inconclusive' as const),
      matchedFindingId: match?.id ?? null,
    };
  });

  return evaluateCostWiseCi({
    scope: snapshot.scope,
    complete: true,
    findings: snapshot.findings.map(({ id, evidenceLevel }) => ({ id, evidenceLevel })),
    evidence,
  });
}
