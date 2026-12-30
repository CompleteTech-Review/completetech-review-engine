import { z } from 'zod';
import { assessDataStewardCi } from './data-steward-ci.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value.trim().length > 0);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const associationSchema = scopeSchema.extend({
  invocationId: id,
  modelUniqueId: id,
  testUniqueId: id,
  findingId: id,
  verified: z.boolean(),
});
const resultSchema = z.strictObject({
  uniqueId: id,
  status: z.enum(['success', 'pass', 'fail', 'error', 'warn', 'skipped']),
  failures: z.number().int().nonnegative().safe(),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id, headSha: sha, evidenceLevel: z.literal('model_inferred') }),
  invocationId: id,
  modelUniqueId: id,
  testUniqueId: id,
  association: associationSchema,
  complete: z.boolean(),
  runResults: z.strictObject({
    invocationId: id,
    results: z.array(resultSchema).max(10000),
  }),
});

type Scope = z.infer<typeof scopeSchema>;

function sameScope(left: Scope, right: Scope): boolean {
  return (
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha
  );
}

/**
 * Projects a sanitized dbt run_results subset through the shared DataSteward CI
 * assessment. The caller must authenticate the invocation and independently
 * verify the scoped test-to-model-to-finding association before setting verified.
 */
export function assessDataStewardDbtResults(input: unknown, reviewScope: unknown) {
  let parsed: z.infer<typeof inputSchema>;
  let review: Scope;
  try {
    parsed = inputSchema.parse(input);
    review = scopeSchema.parse(reviewScope);
  } catch {
    throw new Error('Invalid DataSteward dbt run_results');
  }

  const { scope, finding, invocationId, modelUniqueId, testUniqueId, association, complete } =
    parsed;
  if (
    !sameScope(scope, review) ||
    finding.headSha !== scope.headSha ||
    !sameScope(scope, association)
  ) {
    throw new Error('DataSteward dbt results scope mismatch');
  }
  if (
    parsed.runResults.invocationId !== invocationId ||
    association.invocationId !== invocationId
  ) {
    throw new Error('DataSteward dbt results invocation mismatch');
  }
  if (
    !modelUniqueId.startsWith('model.') ||
    !testUniqueId.startsWith('test.') ||
    association.modelUniqueId !== modelUniqueId ||
    association.testUniqueId !== testUniqueId
  ) {
    throw new Error('DataSteward dbt results association mismatch');
  }

  const verified = association.verified && association.findingId === finding.id;
  const matchingResults = parsed.runResults.results.filter(
    (result) => result.uniqueId === testUniqueId,
  );
  const oneAssertionFailure =
    matchingResults.length === 1 &&
    matchingResults[0]?.status === 'fail' &&
    matchingResults[0].failures > 0;
  const evidence =
    verified && parsed.runResults.results.length > 0
      ? [
          {
            ...scope,
            findingId: finding.id,
            tool: 'dbt-tests' as const,
            tier: 1 as const,
            source: 'test' as const,
            outcome: oneAssertionFailure ? ('reproduced' as const) : ('inconclusive' as const),
            evidenceRef: `dbt:${invocationId}:${testUniqueId}`,
          },
        ]
      : [];

  return assessDataStewardCi({ scope, finding, complete, evidence }, review);
}
