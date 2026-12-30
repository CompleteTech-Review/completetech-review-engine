import { EVIDENCE_RANK, EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  tenantId: id,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const checkSchema = z.strictObject({
  checkId: id,
  checkName: id,
  tool: z.enum(['toxiproxy', 'chaos-mesh', 'litmus', 'fault-hook-tests']),
  origin: z.enum(['action', 'alert', 'check-run']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  status: z.enum([
    'setup_failed',
    'interrupted',
    'passed',
    'reproduced',
    'verified',
    'inconclusive',
  ]),
  evidenceRef: id,
});
const experimentSchema = scopeSchema.extend({
  experimentId: id,
  checks: z.array(checkSchema).max(1000),
});
const mappingSchema = z.strictObject({ experimentId: id, checkId: id, findingId: id });
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id, headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  discoveryComplete: z.boolean(),
  experiments: z.array(experimentSchema).max(1000),
  links: z.array(mappingSchema).max(10000),
});

/** Projects normalized results through trusted experiment/check-to-finding links.
 * The caller authorizes sources, verifies their authenticity and supplies current scope. */
export function assessResilienceGuardCi(input: unknown) {
  const { scope, finding, discoveryComplete, experiments, links } = inputSchema.parse(input);
  if (
    finding.headSha !== scope.headSha ||
    experiments.some((experiment) =>
      (['tenantId', 'installationId', 'repositoryId', 'headSha'] as const).some(
        (key) => experiment[key] !== scope[key],
      ),
    )
  ) {
    throw new Error('ResilienceGuard CI scope mismatch');
  }

  const experimentIds = new Set<string>();
  const checkKeys = new Set<string>();
  for (const experiment of experiments) {
    if (experimentIds.has(experiment.experimentId)) {
      throw new Error('Duplicate ResilienceGuard CI experiment identity');
    }
    experimentIds.add(experiment.experimentId);
    for (const check of experiment.checks) {
      const key = JSON.stringify([experiment.experimentId, check.checkId]);
      if (checkKeys.has(key)) throw new Error('Duplicate ResilienceGuard CI check identity');
      checkKeys.add(key);
    }
  }

  const linkKeys = new Set<string>();
  for (const link of links) {
    const key = JSON.stringify([link.experimentId, link.checkId]);
    if (linkKeys.has(key)) throw new Error('Duplicate ResilienceGuard CI check mapping');
    if (!checkKeys.has(key))
      throw new Error('ResilienceGuard CI mapping references an unknown check');
    linkKeys.add(key);
  }

  const mappedChecks = experiments.flatMap((experiment) =>
    experiment.checks.flatMap((check) => {
      const link = links.find(
        (candidate) =>
          candidate.experimentId === experiment.experimentId && candidate.checkId === check.checkId,
      );
      return link?.findingId === finding.id ? [check] : [];
    }),
  );

  const matched = discoveryComplete
    ? mappedChecks.filter(
        (check) =>
          (check.source === 'test' && check.status === 'reproduced') ||
          (check.source === 'runtime' && check.status === 'verified'),
      )
    : [];
  let evidenceLevel = finding.evidenceLevel;
  for (const check of matched) {
    const candidate = check.source === 'runtime' ? 'runtime_verified' : 'test_reproduced';
    if (EVIDENCE_RANK[candidate] > EVIDENCE_RANK[evidenceLevel]) evidenceLevel = candidate;
  }

  const checks = experiments.flatMap((experiment) => experiment.checks);
  const counts = {
    setupFailures: checks.filter((check) => check.status === 'setup_failed').length,
    interrupted: checks.filter((check) => check.status === 'interrupted').length,
    passed: checks.filter((check) => check.status === 'passed').length,
  };
  const detail = [
    counts.setupFailures ? `${counts.setupFailures} setup failure(s)` : '',
    counts.interrupted ? `${counts.interrupted} interrupted run(s)` : '',
    counts.passed ? `${counts.passed} passing check(s)` : '',
  ].filter(Boolean);
  const statusDetail = detail.length ? ` ${detail.join(', ')} do not verify a reproduction.` : '';
  const message = !discoveryComplete
    ? `CI evidence availability is unknown because experiment discovery is incomplete.${statusDetail}`
    : checks.length === 0
      ? 'No CI evidence is available for this review.'
      : matched.length === 0
        ? `CI evidence is available, but none supports this finding.${statusDetail}`
        : `Matching CI evidence supports this finding.${statusDetail}`;

  return {
    evidenceLevel,
    evidenceRefs: [...new Set(matched.map((check) => check.evidenceRef))].sort(),
    card: message,
    summary: message,
  };
}
