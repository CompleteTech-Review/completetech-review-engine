import { assessResilienceGuardCi } from './resilience-ci.js';
import { z } from 'zod';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  tenantId: id,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const checkSchema = z.strictObject({
  checkName: id,
  tool: z.enum(['toxiproxy', 'chaos-mesh', 'litmus', 'fault-hook-tests']),
  origin: z.enum(['action', 'alert', 'check-run']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  status: z.enum([
    'setup_failed',
    'interrupted',
    'passed',
    'reproduced',
    'verified',
    'inconclusive',
  ]),
  evidenceRef: id,
});
const selectionSchema = z.strictObject({ experimentId: id, checkId: id, attemptId: id });
const observationSchema = scopeSchema
  .extend({
    experimentId: id,
    checkId: id,
    attemptId: id,
  })
  .extend(checkSchema.shape);
const linkSchema = z.strictObject({ experimentId: id, checkId: id, findingId: id });
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id, headSha: sha, evidenceLevel: z.string() }),
  discoveryComplete: z.boolean(),
  selections: z.array(selectionSchema).max(10000),
  observations: z.array(observationSchema).max(10000),
  links: z.array(linkSchema).max(10000),
});

const pairKey = (experimentId: string, checkId: string) => JSON.stringify([experimentId, checkId]);
const attemptKey = (experimentId: string, checkId: string, attemptId: string) =>
  JSON.stringify([experimentId, checkId, attemptId]);
const sameScope = (left: z.infer<typeof scopeSchema>, right: z.infer<typeof scopeSchema>) =>
  left.tenantId === right.tenantId &&
  left.installationId === right.installationId &&
  left.repositoryId === right.repositoryId &&
  left.headSha === right.headSha;

/** Applies caller-selected attempt identities before projecting normalized CI results. */
export function selectResilienceGuardCiAttemptEvidence(input: unknown) {
  const parsed = inputSchema.parse(input);
  const selections = new Map<string, z.infer<typeof selectionSchema>>();
  for (const selection of parsed.selections) {
    const key = pairKey(selection.experimentId, selection.checkId);
    if (selections.has(key)) throw new Error('Duplicate selected ResilienceGuard CI attempt');
    selections.set(key, selection);
  }

  const byAttempt = new Map<string, z.infer<typeof observationSchema>[]>();
  for (const observation of parsed.observations) {
    const key = attemptKey(observation.experimentId, observation.checkId, observation.attemptId);
    const matches = byAttempt.get(key) ?? [];
    matches.push(observation);
    byAttempt.set(key, matches);
  }

  const admitted = new Map<string, z.infer<typeof observationSchema>>();
  let complete = parsed.discoveryComplete;
  for (const [key, selection] of selections) {
    const candidates =
      byAttempt.get(attemptKey(selection.experimentId, selection.checkId, selection.attemptId)) ??
      [];
    if (
      candidates.length === 0 ||
      candidates.some((candidate) => !sameScope(candidate, parsed.scope))
    ) {
      complete = false;
      continue;
    }
    const canonical = JSON.stringify(candidates[0]);
    if (candidates.some((candidate) => JSON.stringify(candidate) !== canonical)) {
      complete = false;
      continue;
    }
    admitted.set(key, candidates[0]!);
  }

  const experiments = new Map<
    string,
    {
      tenantId: string;
      installationId: number;
      repositoryId: number;
      headSha: string;
      experimentId: string;
      checks: unknown[];
    }
  >();
  for (const observation of admitted.values()) {
    const experiment = experiments.get(observation.experimentId) ?? {
      ...parsed.scope,
      experimentId: observation.experimentId,
      checks: [],
    };
    experiment.checks.push({
      checkId: observation.checkId,
      checkName: observation.checkName,
      tool: observation.tool,
      origin: observation.origin,
      tier: observation.tier,
      source: observation.source,
      status: observation.status,
      evidenceRef: observation.evidenceRef,
    });
    experiments.set(observation.experimentId, experiment);
  }

  const links = parsed.links.filter((link) =>
    admitted.has(pairKey(link.experimentId, link.checkId)),
  );
  return assessResilienceGuardCi({
    scope: parsed.scope,
    finding: parsed.finding,
    discoveryComplete: complete,
    experiments: [...experiments.values()],
    links,
  });
}
