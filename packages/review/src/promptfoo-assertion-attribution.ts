import { z } from 'zod';
import { assessModelGuardCi } from './model-guard-ci.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const opaqueId = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const identitySchema = z.strictObject({
  evaluationId: opaqueId,
  promptRevision: opaqueId,
  caseId: opaqueId,
  assertionId: opaqueId,
});
const resultSchema = identitySchema.extend({ status: z.enum(['passed', 'failed', 'error']) });
const findingSchema = z.strictObject({
  id: opaqueId,
  headSha: sha,
  evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
});
const associationSchema = scopeSchema.extend(identitySchema.shape).extend({
  findingId: opaqueId,
  source: z.enum(['test', 'runtime']),
  evidenceRef: opaqueId,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  complete: z.boolean(),
  results: z.array(resultSchema).max(1000),
  associations: z.array(associationSchema).max(1000),
});

type AssertionIdentity = z.infer<typeof identitySchema>;
type Result = z.infer<typeof resultSchema>;
type Association = z.infer<typeof associationSchema>;

function assertionKey(value: AssertionIdentity): string {
  return JSON.stringify([
    value.evaluationId,
    value.promptRevision,
    value.caseId,
    value.assertionId,
  ]);
}

/**
 * Projects caller-verified, normalized promptfoo assertion results into the
 * ModelGuard CI contract. The caller must authorize scope and attest each
 * finding association; this function neither authenticates nor executes CI.
 */
export function assessModelGuardPromptfooAssertions(input: unknown) {
  const { scope, finding, complete, results, associations } = inputSchema.parse(input);
  if (finding.headSha !== scope.headSha) throw new Error('ModelGuard promptfoo scope mismatch');
  for (const association of associations) {
    if (
      association.installationId !== scope.installationId ||
      association.repositoryId !== scope.repositoryId ||
      association.headSha !== scope.headSha
    ) {
      throw new Error('ModelGuard promptfoo association scope mismatch');
    }
  }

  const resultsByAssertion = new Map<string, Result[]>();
  for (const result of results) {
    const key = assertionKey(result);
    resultsByAssertion.set(key, [...(resultsByAssertion.get(key) ?? []), result]);
  }
  const bindingsByAssertion = new Map<string, Association[]>();
  for (const association of associations) {
    const key = assertionKey(association);
    bindingsByAssertion.set(key, [...(bindingsByAssertion.get(key) ?? []), association]);
  }

  const evidence = [];
  for (const [key, bindings] of bindingsByAssertion) {
    if (bindings.length !== 1) continue;
    const association = bindings[0]!;
    const observations = resultsByAssertion.get(key) ?? [];
    const statuses = new Set(observations.map((item) => item.status));
    const status = statuses.size === 1 ? [...statuses][0] : undefined;
    evidence.push({
      ...scope,
      findingId: association.findingId,
      tool: 'promptfoo' as const,
      tier: 1 as const,
      source: association.source,
      outcome: status === 'failed' ? ('reproduced' as const) : ('inconclusive' as const),
      evidenceRef: association.evidenceRef,
    });
  }

  return assessModelGuardCi({ scope, finding, complete, evidence });
}
