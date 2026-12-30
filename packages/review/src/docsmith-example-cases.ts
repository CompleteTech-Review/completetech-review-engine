import { evaluateDocSmithSnapshot } from './docsmith-snapshot.js';
import { z } from 'zod';

const headSha = z.string().regex(/^[a-f0-9]{40}$/);
const reviewScope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
});
const scope = reviewScope.extend({ headSha });
const identity = z.strictObject({
  documentPath: z.string().min(1).max(1000).regex(/\S/),
  exampleId: z.string().min(1).max(200).regex(/\S/),
  suite: z.string().min(1).max(200).regex(/\S/),
});
const observation = scope.extend(identity.shape).extend({
  status: z.enum(['failed', 'passed', 'skipped']),
  runComplete: z.boolean(),
});
const association = scope.extend(identity.shape).extend({
  findingId: z.string().min(1).max(200).regex(/\S/),
});
const evidence = scope.extend({
  tool: z.enum(['external-link-check', 'typedoc-build', 'sphinx-build', 'example-tests']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['static_tool', 'test', 'runtime']),
  outcome: z.enum(['failed', 'passed']),
  findingId: z.string().min(1).max(200).regex(/\S/).nullable(),
});
const inputSchema = z.strictObject({
  scope,
  complete: z.boolean(),
  findings: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(200).regex(/\S/),
        evidenceLevel: z.enum(['static_tool', 'test_reproduced', 'runtime_verified']),
        reviewScope,
        headSha,
      }),
    )
    .max(1000),
  evidence: z.array(evidence).max(2000),
  observations: z.array(observation).max(2000),
  associations: z.array(association).max(2000),
});

type Identity = z.infer<typeof identity>;
const identityKey = (value: Identity) =>
  JSON.stringify([value.documentPath, value.exampleId, value.suite]);

/**
 * Binds caller-verified finding associations to bounded example case observations,
 * then delegates the review-wide projection. This function does not authenticate
 * the caller, execute examples, or verify association truth.
 */
export function evaluateDocSmithExampleCases(input: unknown) {
  const parsed = inputSchema.parse(input);
  for (const item of [...parsed.observations, ...parsed.associations]) {
    if (
      item.installationId !== parsed.scope.installationId ||
      item.repositoryId !== parsed.scope.repositoryId ||
      item.headSha !== parsed.scope.headSha
    ) {
      throw new Error('DocSmith example case scope mismatch');
    }
  }

  const observationCounts = new Map<string, number>();
  const associationCounts = new Map<string, number>();
  for (const item of parsed.observations) {
    const key = identityKey(item);
    observationCounts.set(key, (observationCounts.get(key) ?? 0) + 1);
  }
  for (const item of parsed.associations) {
    const key = identityKey(item);
    associationCounts.set(key, (associationCounts.get(key) ?? 0) + 1);
  }
  const associationsByKey = new Map(parsed.associations.map((item) => [identityKey(item), item]));
  const observedEvidence = parsed.observations.map((item) => ({
    installationId: item.installationId,
    repositoryId: item.repositoryId,
    headSha: item.headSha,
    tool: 'example-tests' as const,
    tier: 1 as const,
    source: 'test' as const,
    outcome: item.status === 'failed' ? ('failed' as const) : ('passed' as const),
    findingId: null,
  }));
  const boundEvidence = parsed.observations.flatMap((item) => {
    const key = identityKey(item);
    const linked = associationsByKey.get(key);
    if (
      observationCounts.get(key) !== 1 ||
      associationCounts.get(key) !== 1 ||
      !linked ||
      item.status !== 'failed' ||
      !item.runComplete
    )
      return [];
    return [
      {
        installationId: item.installationId,
        repositoryId: item.repositoryId,
        headSha: item.headSha,
        tool: 'example-tests' as const,
        tier: 1 as const,
        source: 'test' as const,
        outcome: 'failed' as const,
        findingId: linked.findingId,
      },
    ];
  });

  return evaluateDocSmithSnapshot({
    scope: parsed.scope,
    complete: parsed.complete,
    findings: parsed.findings,
    evidence: [...parsed.evidence, ...observedEvidence, ...boundEvidence],
  });
}
