import { evaluatePipelineGuardEvidence } from './pipeline-guard-evidence.js';
import { z } from 'zod';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
});
const identitySchema = z.string().min(1).max(256).regex(/\S/u);
const fingerprintSchema = z.string().min(1).max(512).regex(/\S/u);
const bindingSchema = z.strictObject({
  deploymentId: identitySchema,
  environment: identitySchema,
  artifactIdentity: identitySchema,
  fingerprint: fingerprintSchema,
  scope: scopeSchema,
});
const observationSchema = bindingSchema.extend({
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  reproduced: z.boolean(),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    fingerprint: fingerprintSchema,
    headSha: scopeSchema.shape.headSha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  }),
  expected: bindingSchema,
  complete: z.boolean(),
  observations: z.array(observationSchema).max(2000),
});

const sameScope = (a: z.infer<typeof scopeSchema>, b: z.infer<typeof scopeSchema>) =>
  a.installationId === b.installationId &&
  a.repositoryId === b.repositoryId &&
  a.headSha === b.headSha;
const bindingKey = (value: z.infer<typeof bindingSchema>) =>
  JSON.stringify([
    value.deploymentId,
    value.environment,
    value.artifactIdentity,
    value.fingerprint,
    value.scope.installationId,
    value.scope.repositoryId,
    value.scope.headSha,
  ]);

/**
 * Correlate normalized smoke observations to an independently established deployment
 * binding before projecting them through the shared PipelineGuard evidence evaluator.
 * Callers remain responsible for authorizing sources, establishing snapshot completeness,
 * and verifying the deployment, artifact, environment, fingerprint and smoke outcome.
 */
export function evaluatePipelineDeploymentBinding(input: unknown) {
  const checked = inputSchema.parse(input);
  if (
    !sameScope(checked.scope, checked.expected.scope) ||
    !sameScope(checked.scope, {
      installationId: checked.scope.installationId,
      repositoryId: checked.scope.repositoryId,
      headSha: checked.finding.headSha,
    }) ||
    checked.finding.fingerprint !== checked.expected.fingerprint ||
    checked.observations.some((item) => !sameScope(item.scope, checked.scope))
  )
    throw new Error('PipelineGuard deployment evidence scope or finding mismatch');

  const keys = checked.observations.map(bindingKey);
  if (new Set(keys).size !== keys.length)
    throw new Error('Ambiguous duplicate deployment smoke identity');

  const expectedKey = bindingKey(checked.expected);
  const matched = checked.observations.filter((item) => bindingKey(item) === expectedKey);
  const result = evaluatePipelineGuardEvidence(
    {
      scope: checked.scope,
      complete: checked.complete,
      evidence: matched.map(({ scope, fingerprint, tier, source, reproduced }) => ({
        ...scope,
        fingerprint,
        tier,
        source,
        reproduced,
      })),
    },
    checked.finding,
    checked.scope,
  );
  const message =
    result.ciEvidence === 'none'
      ? 'No PipelineGuard deployment smoke evidence is available.'
      : result.ciEvidence === 'unknown'
        ? 'PipelineGuard deployment smoke evidence availability is unknown.'
        : 'PipelineGuard deployment smoke evidence is available.';
  return {
    evidenceLevel: result.evidenceLevel,
    ciEvidence: result.ciEvidence,
    card: message,
    summary: message,
  };
}
