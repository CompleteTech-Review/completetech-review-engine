import { z } from 'zod';
import { projectTestPilotRetryOutcomes } from './testpilot-retry-outcomes.js';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const idSchema = z.string().min(1).max(200).regex(/\S/u);
const identitySchema = z.strictObject({ runId: idSchema, suiteId: idSchema, testId: idSchema });
const inputSchema = z.strictObject({
  scope: scopeSchema,
  findings: z
    .array(
      z.strictObject({
        id: idSchema,
        evidenceLevel: z.enum([
          'model_inferred',
          'static_tool',
          'test_reproduced',
          'runtime_verified',
        ]),
      }),
    )
    .max(1000),
  expected: z.array(identitySchema).max(2000),
  attempts: z
    .array(
      scopeSchema.extend({
        ...identitySchema.shape,
        attemptId: idSchema,
        attemptNumber: z.number().int().min(1).max(100),
        attemptCount: z.number().int().min(1).max(100),
        finalAttemptId: idSchema,
        kind: z.enum([
          'test-runs',
          'coverage',
          'hypothesis',
          'fast-check',
          'stryker',
          'alert',
          'check-run',
        ]),
        tier: z.union([z.literal(1), z.literal(2)]),
        source: z.enum(['test', 'runtime', 'context']),
        outcome: z.enum(['failed', 'passed', 'skipped']),
        matchedFindingId: idSchema.nullable(),
      }),
    )
    .max(2000),
});

type Identity = z.infer<typeof identitySchema>;
const identityKey = (identity: Identity) =>
  JSON.stringify([identity.runId, identity.suiteId, identity.testId]);
const compareIdentity = (a: Identity, b: Identity) => identityKey(a).localeCompare(identityKey(b));

/**
 * Assesses a normalized retry inventory against an independent bounded roster.
 * The roster is scoped by the enclosing installation, repository and head. Retry
 * chain validation and terminal selection remain owned by the retry projector.
 */
export function assessTestPilotExpectedRetryInventory(input: unknown) {
  const snapshot = inputSchema.parse(input);
  const expectedByKey = new Map<string, Identity>();
  for (const identity of snapshot.expected) {
    const key = identityKey(identity);
    if (expectedByKey.has(key)) throw new TypeError('Duplicate expected test identity');
    expectedByKey.set(key, identity);
  }

  const representedByKey = new Map<string, Identity>();
  for (const attempt of snapshot.attempts) {
    if (
      attempt.installationId !== snapshot.scope.installationId ||
      attempt.repositoryId !== snapshot.scope.repositoryId ||
      attempt.headSha !== snapshot.scope.headSha
    )
      throw new TypeError('Retry attempt scope mismatch');
    const identity = { runId: attempt.runId, suiteId: attempt.suiteId, testId: attempt.testId };
    representedByKey.set(identityKey(identity), identity);
  }

  const missing = [...expectedByKey.entries()]
    .filter(([key]) => !representedByKey.has(key))
    .map(([, identity]) => identity)
    .sort(compareIdentity);
  const unexpected = [...representedByKey.entries()]
    .filter(([key]) => !expectedByKey.has(key))
    .map(([, identity]) => identity)
    .sort(compareIdentity);
  const complete = missing.length === 0 && unexpected.length === 0;
  const projected = projectTestPilotRetryOutcomes({
    scope: snapshot.scope,
    findings: snapshot.findings,
    attempts: snapshot.attempts,
  });
  const assessment = complete
    ? projected
    : {
        ...projected,
        findings: projected.findings.map((result, index) => ({
          ...result,
          evidenceLevel: snapshot.findings[index]!.evidenceLevel,
        })),
      };

  return {
    complete,
    expected: [...expectedByKey.values()].sort(compareIdentity),
    missing,
    unexpected,
    assessment,
  };
}
