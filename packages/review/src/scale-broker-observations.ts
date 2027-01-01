import { z } from 'zod';
import { assignEvidenceLevel } from '@ctr/core';
import { assessScaleArchitectEvidence } from './scale-architect-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const findingSchema = z.strictObject({
  id: z.string().min(1).regex(/\S/),
  headSha: sha,
  evidenceLevel: z.literal('model_inferred'),
});
const existingEvidenceSchema = scopeSchema
  .extend({
    findingId: z.string().min(1).regex(/\S/),
    tool: z.enum(['k6-stress', 'toxiproxy', 'broker-diagnostics']),
    tier: z.union([z.literal(1), z.literal(2)]),
    outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
    source: z.enum(['test', 'runtime']),
    evidenceLevel: z.enum(['test_reproduced', 'runtime_verified']),
    evidenceRef: z
      .string()
      .max(200)
      .refine((ref) => ref.trim().length > 0),
  })
  .refine((item) => item.evidenceLevel === assignEvidenceLevel(item.source));
const brokerScopeSchema = z.strictObject({
  broker: z.string().min(1).regex(/\S/),
  queue: z.strictObject({
    namespace: z.string().min(1).regex(/\S/),
    name: z.string().min(1).regex(/\S/),
  }),
});
const observationSchema = scopeSchema.extend({
  brokerScope: brokerScopeSchema,
  diagnosticId: z.string().min(1).regex(/\S/),
  tool: z.literal('broker-diagnostics'),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
  evidenceRef: z
    .string()
    .max(200)
    .refine((ref) => ref.trim().length > 0),
});
const findingLinkSchema = scopeSchema.extend({
  brokerScope: brokerScopeSchema,
  diagnosticId: z.string().min(1).regex(/\S/),
  findingId: z.string().min(1).regex(/\S/),
});

function sameScope(left: z.infer<typeof scopeSchema>, right: z.infer<typeof scopeSchema>): boolean {
  return (
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha
  );
}

/**
 * Adapt caller-normalized broker observations to the finding-ID evidence format.
 * Links must be independently verified by the caller. Only a unique exact match
 * in installation, repository, head, broker, queue, and diagnostic identity binds.
 */
export function assessScaleArchitectBrokerObservations(input: {
  scope: z.infer<typeof scopeSchema>;
  finding: { id: string; headSha: string; evidenceLevel: 'model_inferred' };
  complete: boolean;
  evidence?: unknown[];
  observations: unknown[];
  findingLinks: unknown[];
}) {
  const scope = scopeSchema.parse(input.scope);
  const finding = findingSchema.parse(input.finding);
  const complete = z.boolean().parse(input.complete);
  const evidence = z
    .array(existingEvidenceSchema)
    .max(1000)
    .parse(input.evidence ?? []);
  const observations = z.array(observationSchema).max(1000).parse(input.observations);
  const links = z.array(findingLinkSchema).max(1000).parse(input.findingLinks);
  // Validate the captured evidence inventory before resolving broker
  // duplicates. This also checks its scope, finding and completeness contract.
  assessScaleArchitectEvidence({
    scope,
    finding,
    complete,
    evidence,
  });
  if (observations.some((observation) => !sameScope(observation, scope)))
    throw new Error('ScaleArchitect evidence scope mismatch');

  const key = (item: z.infer<typeof observationSchema> | z.infer<typeof findingLinkSchema>) =>
    JSON.stringify([
      item.installationId,
      item.repositoryId,
      item.headSha,
      item.brokerScope.broker,
      item.brokerScope.queue.namespace,
      item.brokerScope.queue.name,
      item.diagnosticId,
    ]);
  const observationKey = (item: z.infer<typeof observationSchema>) =>
    JSON.stringify([
      item.installationId,
      item.repositoryId,
      item.headSha,
      item.brokerScope.broker,
      item.brokerScope.queue.namespace,
      item.brokerScope.queue.name,
      item.diagnosticId,
      item.evidenceRef,
    ]);
  const linksByKey = new Map<string, Set<string>>();
  for (const link of links) {
    const id = key(link);
    const findingIds = linksByKey.get(id) ?? new Set<string>();
    findingIds.add(link.findingId);
    linksByKey.set(id, findingIds);
  }
  const groups = new Map<string, z.infer<typeof observationSchema>[]>();
  for (const observation of observations) {
    const id = observationKey(observation);
    const group = groups.get(id) ?? [];
    group.push(observation);
    groups.set(id, group);
  }
  const adapted = [...groups.values()].map((group) => {
    const observation = group[0]!;
    const claimKeys = new Set(
      group.map((item) => JSON.stringify([item.outcome, item.source, item.tier])),
    );
    const conflictingClaims = claimKeys.size > 1;
    const findingIds = linksByKey.get(key(observation));
    return {
      installationId: observation.installationId,
      repositoryId: observation.repositoryId,
      headSha: observation.headSha,
      findingId: findingIds?.size === 1 ? [...findingIds][0] : `${finding.id}\u0000unmatched`,
      tool: observation.tool,
      tier: observation.tier,
      outcome: conflictingClaims ? 'inconclusive' : observation.outcome,
      source: observation.source,
      evidenceLevel: observation.source === 'runtime' ? 'runtime_verified' : 'test_reproduced',
      evidenceRef: observation.evidenceRef,
    };
  });
  return assessScaleArchitectEvidence({
    scope,
    finding,
    complete,
    evidence: [...evidence, ...adapted],
  });
}
