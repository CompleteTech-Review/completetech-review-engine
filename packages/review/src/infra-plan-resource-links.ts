import { EVIDENCE_RANK, EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const address = z
  .string()
  .min(1)
  .max(2048)
  .refine((value) => value === value.trim());
const scopeSchema = z.strictObject({
  tenantId: id,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const observationSchema = z.strictObject({
  address,
  change: z.enum(['create', 'update', 'delete', 'replace', 'no-op', 'read']),
  observationRef: id,
});
const planSchema = scopeSchema.extend({
  tool: z.enum(['terraform-plan', 'opentofu-plan']),
  complete: z.boolean(),
  observations: z.array(observationSchema).max(1000),
});
const linkSchema = scopeSchema.extend({
  findingId: id,
  address,
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
  independentlyVerified: z.boolean(),
  evidenceRef: id,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id, headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  plan: planSchema,
  links: z.array(linkSchema).max(1000),
});

/**
 * Correlates a trusted sanitized plan snapshot with independently verified
 * finding outcomes. Callers must authorize the scope and verify provenance,
 * freshness, collection completeness and link verification before supplying it.
 * This function does not ingest plans, authenticate evidence or publish results.
 */
export function assessInfraPlanResourceLinks(input: unknown) {
  let parsed: z.infer<typeof inputSchema>;
  try {
    parsed = inputSchema.parse(input);
  } catch {
    // Zod issues can include input details. Keep parser errors free of fixture or plan data.
    throw new Error('Invalid InfraSentry plan resource link snapshot');
  }
  const { scope, finding, plan, links } = parsed;
  const sameScope = (candidate: z.infer<typeof scopeSchema>) =>
    candidate.tenantId === scope.tenantId &&
    candidate.installationId === scope.installationId &&
    candidate.repositoryId === scope.repositoryId;
  if (!sameScope(plan) || links.some((item) => !sameScope(item)))
    throw new Error('InfraSentry plan resource link scope mismatch');
  if (finding.headSha !== scope.headSha) throw new Error('InfraSentry finding head mismatch');

  const stale = plan.headSha !== scope.headSha;
  const relevantLinks = stale
    ? []
    : links.filter((item) => item.headSha === scope.headSha && item.findingId === finding.id);
  const byAddress = new Map<string, { observationRefs: Set<string>; evidenceRefs: Set<string> }>();
  if (!stale) {
    for (const observation of plan.observations) {
      const matching = relevantLinks.filter((item) => item.address === observation.address);
      if (!matching.length) continue;
      const entry = byAddress.get(observation.address) ?? {
        observationRefs: new Set<string>(),
        evidenceRefs: new Set<string>(),
      };
      entry.observationRefs.add(observation.observationRef);
      for (const item of matching) {
        if (item.independentlyVerified && item.outcome === 'reproduced')
          entry.evidenceRefs.add(item.evidenceRef);
      }
      byAddress.set(observation.address, entry);
    }
  }
  const linked = [...byAddress.entries()].sort(([a], [b]) => a.localeCompare(b));
  let evidenceLevel = finding.evidenceLevel;
  if (
    linked.some(([, refs]) => refs.evidenceRefs.size > 0) &&
    EVIDENCE_RANK.test_reproduced > EVIDENCE_RANK[evidenceLevel]
  )
    evidenceLevel = 'test_reproduced';

  const message = stale
    ? 'The Terraform/OpenTofu plan is stale for this review head; no resources were linked.'
    : linked.some(([, refs]) => refs.evidenceRefs.size > 0)
      ? 'Exact plan resource addresses have independently verified reproduced finding outcomes.'
      : plan.observations.length
        ? 'Plan resources were observed, but no exact address has independently verified reproduced support.'
        : plan.complete
          ? 'No plan resource observations are available for this review.'
          : 'Plan resource collection is incomplete; availability is unknown.';
  const summary = `${message}${plan.complete ? '' : ' The plan collection is incomplete.'}`;
  return {
    evidenceLevel,
    links: linked.map(([resourceAddress, refs]) => ({
      address: resourceAddress,
      observationRefs: [...refs.observationRefs].sort(),
      evidenceRefs: [...refs.evidenceRefs].sort(),
    })),
    card: summary,
    summary,
  };
}
