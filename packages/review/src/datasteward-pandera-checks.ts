import { createHash } from 'node:crypto';
import { z } from 'zod';
import { assessDataStewardCi } from './data-steward-ci.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const identity = z.string().trim().min(1).max(256);
const columnName = z.string().min(1).max(256).regex(/\S/);
const scopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('dataframe') }),
  z.strictObject({ kind: z.literal('column'), name: columnName }),
]);
const validationScope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const checkSchema = z.strictObject({
  datasetId: identity,
  schemaRevision: identity,
  scope: scopeSchema,
  checkId: identity,
  status: z.enum(['failed', 'passed', 'schema_loading_error', 'skipped', 'unknown']),
  failureCount: z.number().int().nonnegative().safe(),
  attribution: z
    .strictObject({
      findingId: z.string().min(1).max(512).regex(/\S/),
      datasetId: identity,
      schemaRevision: identity,
      scope: scopeSchema,
      checkId: identity,
    })
    .nullable(),
});
const inputSchema = z.strictObject({
  scope: validationScope,
  finding: z.strictObject({
    id: z.string().min(1).max(512).regex(/\S/),
    headSha: sha,
    evidenceLevel: z.literal('model_inferred'),
  }),
  complete: z.boolean(),
  datasetId: identity,
  schemaRevision: identity,
  checks: z.array(checkSchema).max(1000),
});

type Check = z.infer<typeof checkSchema>;

function key(check: Pick<Check, 'datasetId' | 'schemaRevision' | 'scope' | 'checkId'>) {
  return JSON.stringify([check.datasetId, check.schemaRevision, check.scope, check.checkId]);
}

/**
 * Convert trusted, normalized Pandera summaries into the existing DataSteward
 * assessment. The caller must establish CI provenance, current-head freshness,
 * complete coverage, and each attribution independently. Raw records and
 * individual failure values are neither accepted nor returned.
 */
export function assessDataStewardPanderaChecks(input: unknown, reviewScope: unknown) {
  let parsed: z.infer<typeof inputSchema>;
  try {
    parsed = inputSchema.parse(input);
  } catch {
    throw new Error('Invalid Pandera validation summary');
  }

  const seen = new Map<string, Check>();
  for (const check of parsed.checks) {
    const tupleKey = key(check);
    const prior = seen.get(tupleKey);
    if (prior && JSON.stringify(prior) !== JSON.stringify(check)) {
      throw new Error('Conflicting Pandera validation observations');
    }
    seen.set(tupleKey, check);
  }

  const evidence = [...seen.values()].map((check, index) => {
    const tupleMatches =
      check.datasetId === parsed.datasetId &&
      check.schemaRevision === parsed.schemaRevision &&
      check.attribution?.datasetId === check.datasetId &&
      check.attribution.schemaRevision === check.schemaRevision &&
      JSON.stringify(check.attribution.scope) === JSON.stringify(check.scope) &&
      check.attribution.checkId === check.checkId;
    const attributed = tupleMatches && check.attribution?.findingId === parsed.finding.id;
    const failed = check.status === 'failed' && check.failureCount > 0 && attributed;
    const passed = check.status === 'passed' && check.failureCount === 0;

    if (
      (check.status === 'failed' && check.failureCount === 0) ||
      (check.status === 'passed' && check.failureCount !== 0)
    ) {
      throw new Error('Malformed Pandera failure count');
    }

    return {
      ...parsed.scope,
      findingId: failed ? parsed.finding.id : `pandera-unmatched-${index}`,
      tool: 'pandera' as const,
      tier: 1 as const,
      source: 'test' as const,
      outcome: failed
        ? ('reproduced' as const)
        : passed
          ? ('passed' as const)
          : ('inconclusive' as const),
      evidenceRef: `pandera:${createHash('sha256').update(key(check)).digest('hex').slice(0, 32)}`,
    };
  });

  return assessDataStewardCi(
    { scope: parsed.scope, finding: parsed.finding, complete: parsed.complete, evidence },
    reviewScope,
  );
}
