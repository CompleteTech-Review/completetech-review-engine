import { z } from 'zod';
import { assessDataGuardMigrationOutcomes } from './dataguard-migration-outcomes.js';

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
const attemptSchema = scopeSchema.extend({
  runId: id,
  migrationId: id,
  stepKey: id,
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
  attempts: z.array(attemptSchema).max(2000),
});

/**
 * Selects caller-attested terminal attempts from complete normalized migration
 * retry chains, then delegates evidence assessment to the established adapter.
 * It does not execute SQL or authenticate the caller's records or attestations.
 */
export function assessMigrationStepRetryEvidence(input: unknown) {
  const snapshot = inputSchema.parse(input);
  if (snapshot.finding.headSha !== snapshot.scope.headSha)
    throw new TypeError('Migration retry evidence scope mismatch');

  type Attempt = z.infer<typeof attemptSchema>;
  const groups = new Map<string, Attempt[]>();
  for (const attempt of snapshot.attempts) {
    if (
      attempt.installationId !== snapshot.scope.installationId ||
      attempt.repositoryId !== snapshot.scope.repositoryId ||
      attempt.headSha !== snapshot.scope.headSha
    )
      throw new TypeError('Migration retry attempt scope mismatch');
    const key = JSON.stringify([attempt.runId, attempt.migrationId, attempt.stepKey]);
    const group = groups.get(key) ?? [];
    group.push(attempt);
    groups.set(key, group);
  }

  const terminalGroups: Array<{ key: string; terminal: Attempt }> = [];
  for (const [key, group] of groups) {
    const first = group[0]!;
    if (group.length !== first.attemptCount)
      throw new TypeError('Incomplete migration retry attempt inventory');
    const numbers = new Set<number>();
    const ids = new Set<string>();
    for (const attempt of group) {
      if (
        attempt.attemptCount !== first.attemptCount ||
        attempt.finalAttemptId !== first.finalAttemptId
      )
        throw new TypeError('Inconsistent final migration retry attempt marker');
      if (numbers.has(attempt.attemptNumber) || ids.has(attempt.attemptId))
        throw new TypeError('Duplicate migration retry attempt identity');
      numbers.add(attempt.attemptNumber);
      ids.add(attempt.attemptId);
    }
    for (let number = 1; number <= first.attemptCount; number++)
      if (!numbers.has(number)) throw new TypeError('Incomplete migration retry attempt inventory');
    const terminal = group.find((attempt) => attempt.attemptId === first.finalAttemptId);
    if (!terminal || terminal.attemptNumber !== first.attemptCount)
      throw new TypeError('Missing or inconsistent terminal migration retry attempt');
    terminalGroups.push({ key, terminal });
  }

  terminalGroups.sort((a, b) => a.key.localeCompare(b.key));
  return assessDataGuardMigrationOutcomes({
    scope: snapshot.scope,
    finding: snapshot.finding,
    complete: snapshot.complete,
    migrations: terminalGroups.map(({ terminal }, index) => ({
      ...snapshot.scope,
      migrationId: `retry-group-${index + 1}`,
      steps: [
        {
          stepKey: 'terminal',
          name: terminal.name,
          outcome: terminal.outcome,
          findingIds: terminal.findingIds,
          evidenceRef: terminal.evidenceRef,
        },
      ],
    })),
  });
}
