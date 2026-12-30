import { z } from 'zod';
import { EvidenceLevelSchema } from '@ctr/core';
import { assessInfraSentryCi } from './infra-sentry-ci.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const identifier = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value === value.trim());
const scopeSchema = z.strictObject({
  tenantId: identifier,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const toolSchema = z.enum([
  'terraform-validate',
  'terraform-plan',
  'opentofu-validate',
  'opentofu-plan',
]);
const statusSchema = z.enum(['valid', 'invalid', 'no_changes', 'changes', 'error', 'inconclusive']);
const resultSchema = scopeSchema.extend({
  executionId: identifier,
  tool: toolSchema,
  status: statusSchema,
  changedResources: z.number().int().min(0).max(100_000).optional(),
});
const reproductionSchema = scopeSchema.extend({
  executionId: identifier,
  findingId: identifier,
  verified: z.literal(true),
  method: z.literal('test'),
});
const associationSchema = scopeSchema.extend({
  executionId: identifier,
  findingId: identifier,
  trusted: z.boolean(),
  reproduction: reproductionSchema.optional(),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id: identifier, headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  complete: z.boolean(),
  results: z.array(resultSchema).max(1000),
  associations: z.array(associationSchema).max(1000),
});

function sameScope(scope: z.infer<typeof scopeSchema>, candidate: z.infer<typeof scopeSchema>) {
  return (
    scope.tenantId === candidate.tenantId &&
    scope.installationId === candidate.installationId &&
    scope.repositoryId === candidate.repositoryId &&
    scope.headSha === candidate.headSha
  );
}

/**
 * Offline adapter for bounded, normalized Terraform and OpenTofu summaries.
 * The caller is responsible for authenticating execution and attestation provenance.
 */
export function admitInfraCiSummary(input: unknown) {
  let parsed: z.infer<typeof inputSchema>;
  try {
    parsed = inputSchema.parse(input);
  } catch {
    // Validation errors may contain attacker supplied values; keep the boundary opaque.
    throw new Error('Invalid Infra CI summary');
  }

  const { scope, finding, complete, results, associations } = parsed;
  if (finding.headSha !== scope.headSha || results.some((item) => !sameScope(scope, item))) {
    throw new Error('Invalid Infra CI summary');
  }
  for (const association of associations) {
    if (!sameScope(scope, association)) throw new Error('Invalid Infra CI summary');
    if (association.reproduction && !sameScope(scope, association.reproduction)) {
      throw new Error('Invalid Infra CI summary');
    }
  }

  const seenExecutionIds = new Set<string>();
  for (const result of results) {
    if (seenExecutionIds.has(result.executionId)) {
      throw new Error('Invalid Infra CI summary');
    }
    seenExecutionIds.add(result.executionId);
  }

  const resultByExecution = new Map(results.map((result) => [result.executionId, result]));
  const evidence = associations.flatMap((association) => {
    const result = resultByExecution.get(association.executionId);
    const reproduction = association.reproduction;
    if (
      !result ||
      !association.trusted ||
      association.findingId !== finding.id ||
      !reproduction ||
      reproduction.executionId !== result.executionId ||
      reproduction.findingId !== finding.id ||
      !['invalid', 'changes'].includes(result.status)
    ) {
      return [];
    }
    return [
      {
        ...scope,
        findingId: finding.id,
        tool: result.tool,
        tier: 1 as const,
        source: 'test' as const,
        outcome: 'reproduced' as const,
        evidenceRef: result.executionId,
      },
    ];
  });

  const assessment = assessInfraSentryCi({ scope, finding, complete, evidence });
  const availabilityMessage = complete
    ? 'CI evidence is available, but none reproduces this finding.'
    : 'CI evidence is available, but no result in the available records reproduces this finding. The snapshot is incomplete.';
  return {
    ...assessment,
    ...(results.length > 0 && assessment.evidenceRefs.length === 0
      ? { card: availabilityMessage, summary: availabilityMessage }
      : {}),
    results: results.map(({ executionId, tool, status, changedResources }) => ({
      executionId,
      tool,
      status,
      ...(changedResources === undefined ? {} : { changedResources }),
    })),
  };
}
