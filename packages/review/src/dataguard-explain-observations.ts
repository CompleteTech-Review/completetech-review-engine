import { z } from 'zod';
import { assessDataGuardEvidence } from './data-guard-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim().length > 0);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const findingSchema = z.strictObject({
  id,
  headSha: sha,
  evidenceLevel: z.enum(['model_inferred', 'static_tool']),
});

const observationSchema = z.strictObject({
  evidenceRef: id,
  queryIdentity: id,
  migrationRevision: sha,
  fixtureId: id,
  headSha: sha,
  plan: z.enum(['estimated', 'executed']),
  signals: z.array(z.enum(['sequential-scan', 'index-scan', 'join', 'sort', 'aggregate'])).max(20),
});
const bindingSchema = z.strictObject({
  queryIdentity: id,
  migrationRevision: sha,
  fixtureId: id,
  findingId: id,
  headSha: sha,
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
  executionVerified: z.boolean(),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  complete: z.boolean(),
  observations: z.array(observationSchema).max(1000),
  bindings: z.array(bindingSchema).max(1000),
});

/**
 * Assess redacted EXPLAIN observations against independently trusted bindings.
 * The caller authorizes the scope and verifies the query, reviewed migration,
 * fixture, finding association, execution and collection completeness. This
 * offline adapter does not authenticate or ingest either input.
 */
export function assessDataGuardExplainObservations(input: unknown) {
  const { scope, finding, complete, observations, bindings } = inputSchema.parse(input);
  if (
    finding.headSha !== scope.headSha ||
    observations.some((observation) => observation.headSha !== scope.headSha) ||
    bindings.some((binding) => binding.headSha !== scope.headSha)
  )
    throw new Error('DataGuard EXPLAIN scope mismatch');

  const evidence = observations.map((observation) => {
    const matching = bindings.filter(
      (binding) =>
        binding.queryIdentity === observation.queryIdentity &&
        binding.migrationRevision === observation.migrationRevision &&
        binding.fixtureId === observation.fixtureId &&
        binding.headSha === observation.headSha,
    );
    if (matching.length !== 1) {
      return {
        ...scope,
        findingId: finding.id,
        tool: 'explain' as const,
        tier: 1 as const,
        outcome: 'inconclusive' as const,
        source: 'test' as const,
        evidenceLevel: 'test_reproduced' as const,
        evidenceRef: observation.evidenceRef,
      };
    }
    const binding = matching[0]!;
    const inScope =
      binding.findingId === finding.id &&
      binding.headSha === scope.headSha &&
      observation.headSha === scope.headSha;
    const runtime =
      inScope &&
      observation.plan === 'executed' &&
      binding.executionVerified &&
      binding.outcome === 'reproduced';
    return {
      ...scope,
      findingId: inScope ? binding.findingId : finding.id,
      tool: 'explain' as const,
      tier: 1 as const,
      outcome: inScope ? binding.outcome : ('inconclusive' as const),
      source: runtime ? ('runtime' as const) : ('test' as const),
      evidenceLevel: runtime ? ('runtime_verified' as const) : ('test_reproduced' as const),
      evidenceRef: observation.evidenceRef,
    };
  });

  return assessDataGuardEvidence({ scope, finding, complete, evidence });
}
