import { assessSignalWatchEvidenceForTenant } from './signal-watch-evidence.js';
import { z } from 'zod';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  tenantId: id,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const findingSchema = z.strictObject({
  id,
  headSha: sha,
  evidenceLevel: z.enum(['model_inferred', 'static_tool']),
});
const assertionSchema = scopeSchema.extend({
  testRunId: id,
  testCaseId: id,
  assertionId: id,
  findingId: id,
  outcome: z.enum(['passed', 'failed', 'skipped']),
});
const bindingSchema = scopeSchema.extend({
  testRunId: id,
  tool: z.literal('telemetry-integration-tests'),
  tier: z.literal(1),
  origin: z.literal('action'),
  execution: z.enum(['executed', 'skipped', 'failed']),
  evidenceRef: id,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  complete: z.boolean(),
  assertions: z.array(assertionSchema).max(1000),
  bindings: z.array(bindingSchema).max(1000),
});

/**
 * Project sanitized test assertions using independently supplied Tier 1 run
 * bindings. The caller must authenticate collection, establish provenance,
 * authorize scope and verify the bindings; this function does not ingest data.
 */
export function assessSignalIntegrationAssertionsForTenant(input: unknown) {
  const { scope, finding, complete, assertions, bindings } = inputSchema.parse(input);
  if (finding.headSha !== scope.headSha) throw new Error('SignalWatch evidence scope mismatch');
  if (
    assertions.some((item) => item.tenantId !== scope.tenantId) ||
    bindings.some((item) => item.tenantId !== scope.tenantId)
  ) {
    throw new Error('SignalWatch evidence tenant mismatch');
  }

  const evidence = assertions.flatMap((assertion) => {
    const binding = bindings.find(
      (candidate) =>
        candidate.testRunId === assertion.testRunId &&
        candidate.tenantId === assertion.tenantId &&
        candidate.installationId === assertion.installationId &&
        candidate.repositoryId === assertion.repositoryId &&
        candidate.headSha === assertion.headSha &&
        candidate.tenantId === scope.tenantId &&
        candidate.installationId === scope.installationId &&
        candidate.repositoryId === scope.repositoryId &&
        candidate.headSha === scope.headSha,
    );
    if (!binding || assertion.findingId !== finding.id) return [];
    return [
      {
        tenantId: scope.tenantId,
        installationId: scope.installationId,
        repositoryId: scope.repositoryId,
        headSha: scope.headSha,
        findingId: assertion.findingId,
        tool: binding.tool,
        tier: binding.tier,
        origin: binding.origin,
        outcome:
          assertion.outcome === 'failed' && binding.execution === 'executed'
            ? 'reproduced'
            : assertion.outcome === 'passed'
              ? 'passed'
              : 'inconclusive',
        source: 'test' as const,
        evidenceLevel: 'test_reproduced' as const,
        evidenceRef: binding.evidenceRef,
      },
    ];
  });

  return assessSignalWatchEvidenceForTenant({
    tenantId: scope.tenantId,
    scope: {
      installationId: scope.installationId,
      repositoryId: scope.repositoryId,
      headSha: scope.headSha,
    },
    finding,
    complete,
    observations: evidence,
  });
}
