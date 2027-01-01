import { z } from 'zod';
import { assessMigrationStepRetryEvidence } from './migration-step-retry-evidence.js';

const id = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const expectedStepSchema = scopeSchema.extend({
  runId: id,
  migrationId: id,
  stepKey: id,
});
const attemptSchema = expectedStepSchema.extend({
  attemptId: id,
  attemptNumber: z.number().int().min(1).max(100),
  attemptCount: z.number().int().min(1).max(100),
  finalAttemptId: id,
  name: id,
  outcome: z.enum(['reproduced-failure', 'passed', 'setup-failed', 'skipped', 'inconclusive']),
  findingIds: z.array(id).max(1000),
  evidenceRef: id,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id,
    headSha: z.string().regex(/^[a-f0-9]{40}$/u),
    evidenceLevel: z.enum(['model_inferred', 'static_tool']),
  }),
  complete: z.boolean(),
  expected: z.array(expectedStepSchema).max(2000),
  attempts: z.array(attemptSchema).max(2000),
});

export type ExpectedMigrationStep = {
  runId: string;
  migrationId: string;
  stepKey: string;
};

/**
 * Compares observed normalized migration step groups against an independently
 * supplied expected roster for the admitted head, then delegates terminal
 * selection and finding assessment to `assessMigrationStepRetryEvidence`.
 * It does not execute SQL, connect to databases, discover omitted steps, or
 * authenticate the caller's scope, roster, or attempt attestations.
 */
export function assessMigrationStepInventoryCoverage(input: unknown) {
  const snapshot = inputSchema.parse(input);
  if (snapshot.finding.headSha !== snapshot.scope.headSha)
    throw new TypeError('Migration inventory coverage scope mismatch');

  const expectedByKey = new Map<string, ExpectedMigrationStep>();
  for (const entry of snapshot.expected) {
    if (
      entry.installationId !== snapshot.scope.installationId ||
      entry.repositoryId !== snapshot.scope.repositoryId ||
      entry.headSha !== snapshot.scope.headSha
    )
      throw new TypeError('Migration inventory expectation scope mismatch');
    const key = JSON.stringify([entry.runId, entry.migrationId, entry.stepKey]);
    if (expectedByKey.has(key)) throw new TypeError('Duplicate migration inventory expectation');
    expectedByKey.set(key, {
      runId: entry.runId,
      migrationId: entry.migrationId,
      stepKey: entry.stepKey,
    });
  }

  const observedKeys = new Set<string>();
  for (const attempt of snapshot.attempts) {
    if (
      attempt.installationId !== snapshot.scope.installationId ||
      attempt.repositoryId !== snapshot.scope.repositoryId ||
      attempt.headSha !== snapshot.scope.headSha
    )
      throw new TypeError('Migration retry attempt scope mismatch');
    const key = JSON.stringify([attempt.runId, attempt.migrationId, attempt.stepKey]);
    if (!expectedByKey.has(key)) throw new TypeError('Unexpected migration step group');
    observedKeys.add(key);
  }

  const missingSteps = [...expectedByKey.entries()]
    .filter(([key]) => !observedKeys.has(key))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, step]) => step);

  const effectiveComplete = snapshot.complete && missingSteps.length === 0;
  const assessment = assessMigrationStepRetryEvidence({
    scope: snapshot.scope,
    finding: snapshot.finding,
    complete: effectiveComplete,
    attempts: snapshot.attempts,
  });

  return {
    ...assessment,
    complete: effectiveComplete,
    expectedCount: expectedByKey.size,
    observedCount: observedKeys.size,
    missingSteps,
  };
}
