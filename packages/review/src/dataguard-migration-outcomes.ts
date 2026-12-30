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
  const evidence: Array<{
    installationId: number;
    repositoryId: number;
    headSha: string;
    findingId: string;
    tool: 'temporary-database-migration';
    tier: 1;
    outcome: 'reproduced' | 'passed' | 'inconclusive';
    source: 'test';
    evidenceLevel: 'test_reproduced';
    evidenceRef: string;
  }> = [];
  let hasUnrelatedObservation = false;
  let unrelatedEvidenceRef: string | undefined;
  for (const migration of parsed.migrations) {
    for (const step of migration.steps) {
      const identity = `${migration.migrationId}\u0000${step.stepKey}`;
      if (keys.has(identity)) throw new Error('Ambiguous DataGuard migration step key');
      keys.add(identity);
      for (const findingId of step.findingIds) {
        if (findingId !== parsed.finding.id) {
          hasUnrelatedObservation = true;
          unrelatedEvidenceRef ??= step.evidenceRef;
          continue;
        }
        if (evidence.length === 1000)
          throw new Error('DataGuard migration evidence exceeds 1000 matching records');
        evidence.push({
          ...parsed.scope,
          findingId,
          tool: 'temporary-database-migration',
          tier: 1,
          outcome:
            step.outcome === 'reproduced-failure'
              ? 'reproduced'
              : step.outcome === 'passed'
                ? 'passed'
                : 'inconclusive',
          source: 'test',
          evidenceLevel: 'test_reproduced',
          evidenceRef: step.evidenceRef,
        });
      }
      if (step.findingIds.length === 0) {
        hasUnrelatedObservation = true;
        unrelatedEvidenceRef ??= step.evidenceRef;
      }
    }
  }

  if (hasUnrelatedObservation && evidence.length < 1000) {
    let unrelatedFindingId = '__unlinked_migration_step__';
    while (unrelatedFindingId === parsed.finding.id) unrelatedFindingId += '_';
    if (unrelatedEvidenceRef) {
      evidence.push({
        ...parsed.scope,
        findingId: unrelatedFindingId,
        tool: 'temporary-database-migration',
        tier: 1,
        outcome: 'inconclusive',
        source: 'test',
        evidenceLevel: 'test_reproduced',
        evidenceRef: unrelatedEvidenceRef,
      });
    }
  }

  return assessDataGuardEvidence({
    scope: parsed.scope,
    finding: parsed.finding,
    complete: parsed.complete,
    evidence,
  });
}
