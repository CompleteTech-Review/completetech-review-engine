import { z } from 'zod';
import { assessScaleArchitectEvidence } from './scale-architect-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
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
  const observations = z.array(observationSchema).max(1000).parse(input.observations);
  const links = z.array(findingLinkSchema).max(1000).parse(input.findingLinks);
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
  const linksByKey = new Map<string, Set<string>>();
  for (const link of links) {
    const id = key(link);
    const findingIds = linksByKey.get(id) ?? new Set<string>();
    findingIds.add(link.findingId);
    linksByKey.set(id, findingIds);
  }
  const adapted = observations.map((observation) => {
    const findingIds = linksByKey.get(key(observation));
    return {
      installationId: observation.installationId,
      repositoryId: observation.repositoryId,
      headSha: observation.headSha,
      findingId: findingIds?.size === 1 ? [...findingIds][0] : `${input.finding.id}\u0000unmatched`,
      tool: observation.tool,
      tier: observation.tier,
      outcome: observation.outcome,
      source: observation.source,
      evidenceLevel: observation.source === 'runtime' ? 'runtime_verified' : 'test_reproduced',
      evidenceRef: observation.evidenceRef,
    };
  });
  return assessScaleArchitectEvidence({
    scope: input.scope,
    finding: input.finding,
    complete: input.complete,
    evidence: [...(input.evidence ?? []), ...adapted],
  });
}
