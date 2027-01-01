import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import { evaluatePipelineGuardEvidence } from './pipeline-guard-evidence.js';

const nonEmptyText = z.string().min(1).max(512).regex(/\S/u);
const sanitizedIdentity = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      value === value.trim() &&
      !Array.from(value).some((character) => {
        const codePoint = character.codePointAt(0) ?? 0;
        return codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f);
      }),
  );
const shaSchema = z.string().regex(/^[0-9a-f]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: shaSchema,
});
const findingSchema = z.strictObject({
  fingerprint: nonEmptyText,
  headSha: shaSchema,
  evidenceLevel: EvidenceLevelSchema,
});
const expectedSchema = z.strictObject({
  deploymentIdentity: sanitizedIdentity,
  environment: sanitizedIdentity,
  headSha: shaSchema,
  findingFingerprint: nonEmptyText,
});
const attemptSchema = z.strictObject({
  attemptId: nonEmptyText,
  attempt: z.number().int().positive().safe(),
  deploymentIdentity: sanitizedIdentity,
  environment: sanitizedIdentity,
  headSha: shaSchema,
  findingFingerprint: nonEmptyText,
  outcome: z.enum([
    'test_failed',
    'test_passed',
    'deployment_succeeded',
    'skipped',
    'environment_setup_failed',
  ]),
  verified: z.boolean(),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  expected: expectedSchema,
  attempts: z.array(attemptSchema).max(2000),
  complete: z.boolean(),
});

export type PipelineSmokeAttempt = z.input<typeof attemptSchema>;
export type PipelineSmokeAttemptsInput = z.input<typeof inputSchema>;
export type PipelineSmokeAttemptsResult = {
  readonly status: 'current' | 'stale' | 'missing' | 'unknown';
  readonly latestAttempt: number | null;
  readonly evidenceLevel: z.infer<typeof EvidenceLevelSchema>;
  readonly ciEvidence: 'available' | 'none' | 'unknown';
};

/**
 * Projects caller-verified disposable deployment smoke attempts into the shared
 * PipelineGuard evidence evaluator. The caller supplies sanitized expected
 * deployment/environment/head/finding identity and independently verified
 * attempts. This performs no ingestion, authentication, deployment or publishing.
 */
export function projectPipelineSmokeAttempts(
  input: PipelineSmokeAttemptsInput,
): PipelineSmokeAttemptsResult {
  const parsed = inputSchema.parse(input);
  const { scope, finding, expected, attempts, complete } = parsed;
  if (
    expected.headSha !== scope.headSha ||
    finding.headSha !== scope.headSha ||
    expected.findingFingerprint !== finding.fingerprint
  ) {
    throw new Error('CI evidence scope mismatch');
  }

  const deploymentAttempts = attempts.filter(
    (item) =>
      item.deploymentIdentity === expected.deploymentIdentity &&
      item.environment === expected.environment,
  );
  const sameHead = deploymentAttempts.filter((item) => item.headSha === expected.headSha);
  const latestObserved = [...sameHead].sort((a, b) => b.attempt - a.attempt)[0];
  const latest =
    latestObserved?.findingFingerprint === expected.findingFingerprint ? latestObserved : undefined;
  const stale = deploymentAttempts.length > 0 && latest === undefined;
  const status = !complete ? 'unknown' : latest ? 'current' : stale ? 'stale' : 'missing';
  const projected = evaluatePipelineGuardEvidence(
    {
      scope,
      complete,
      evidence: latest
        ? [
            {
              ...scope,
              fingerprint: expected.findingFingerprint,
              tier: 1,
              source: 'test',
              reproduced: latest.verified && latest.outcome === 'test_failed',
            },
          ]
        : [],
    },
    finding,
    scope,
  );

  return {
    status,
    latestAttempt: latestObserved?.attempt ?? null,
    evidenceLevel: projected.evidenceLevel,
    ciEvidence: projected.ciEvidence,
  };
}
