import { z } from 'zod';
import { assessDataGuardEvidence } from './data-guard-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const nonBlank = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine((value) => value.trim().length > 0);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const stepSchema = z.strictObject({
  stepKey: nonBlank(200),
  name: nonBlank(200),
  outcome: z.enum(['reproduced-failure', 'passed', 'setup-failed', 'skipped', 'inconclusive']),
  findingIds: z.array(nonBlank(200)).max(1000),
  evidenceRef: nonBlank(200),
});
const migrationSchema = scopeSchema.extend({
  migrationId: nonBlank(200),
  steps: z.array(stepSchema).max(1000),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: nonBlank(200),
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool']),
  }),
  complete: z.boolean(),
  migrations: z.array(migrationSchema).max(1000),
});

/**
 * Assess caller-normalized temporary migration observations without executing or
 * interpreting SQL. The caller must independently authenticate the installation,
 * repository and head, verify the migration identity and execution record, and
 * establish each explicit finding-to-step association.
 */
export function assessDataGuardMigrationOutcomes(input: unknown) {
  const parsed = inputSchema.parse(input);
  if (parsed.finding.headSha !== parsed.scope.headSha)
    throw new Error('DataGuard migration evidence scope mismatch');
  if (
    parsed.migrations.some(
      (migration) =>
        migration.installationId !== parsed.scope.installationId ||
        migration.repositoryId !== parsed.scope.repositoryId ||
        migration.headSha !== parsed.scope.headSha,
    )
  )
    throw new Error('DataGuard migration evidence scope mismatch');

  const keys = new Set<string>();
  const evidence = parsed.migrations.flatMap((migration) =>
    migration.steps.flatMap((step) => {
      const identity = `${migration.migrationId}\u0000${step.stepKey}`;
      if (keys.has(identity)) throw new Error('Ambiguous DataGuard migration step key');
      keys.add(identity);
      return step.findingIds.map((findingId) => ({
        ...parsed.scope,
        findingId,
        tool: 'temporary-database-migration' as const,
        tier: 1 as const,
        outcome:
          step.outcome === 'reproduced-failure'
            ? ('reproduced' as const)
            : step.outcome === 'passed'
              ? ('passed' as const)
              : ('inconclusive' as const),
        source: 'test' as const,
        evidenceLevel: 'test_reproduced' as const,
        evidenceRef: step.evidenceRef,
      }));
    }),
  );

  return assessDataGuardEvidence({
    scope: parsed.scope,
    finding: parsed.finding,
    complete: parsed.complete,
    evidence,
  });
}
