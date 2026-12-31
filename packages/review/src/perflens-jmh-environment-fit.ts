import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import { assessPerfLensJmhComparison } from './perflens-jmh-comparisons.js';
import { assessPerfLensJmhSecondaryMetric } from './perflens-jmh-secondary-metrics.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const scopeSchema = z.strictObject({
  tenantId: id,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const findingSchema = z.strictObject({
  id,
  headSha: sha,
  evidenceLevel: EvidenceLevelSchema,
});
const comparisonHeaderSchema = z.object({
  scope: scopeSchema,
  finding: findingSchema,
  selection: z
    .object({
      benchmark: id.optional(),
    })
    .optional(),
  baseline: z
    .object({
      revision: sha.optional(),
    })
    .optional(),
  current: z
    .object({
      revision: sha.optional(),
    })
    .optional(),
});
const profileSchema = z.strictObject({
  side: z.enum(['base', 'candidate']),
  repositoryId: z.number().int().positive().safe(),
  installationId: z.number().int().positive().safe(),
  reviewedHeadSha: sha,
  revision: sha,
  benchmark: id,
  runtimeId: id,
  harnessId: id,
  machineProfileId: id,
});
const inputSchema = z.strictObject({
  comparison: z.unknown(),
  environments: z.array(profileSchema).max(4),
});

type ComparisonResult = {
  evidenceLevel: z.infer<typeof EvidenceLevelSchema>;
  evidenceRefs: string[];
  card: string;
  summary: string;
};

function assessWithEnvironmentFit(
  input: unknown,
  mismatchMessage: string,
  delegate: (comparison: unknown) => ComparisonResult,
): ComparisonResult {
  const parsed = inputSchema.parse(input);
  const header = comparisonHeaderSchema.parse(parsed.comparison);
  if (header.finding.headSha !== header.scope.headSha) {
    throw new Error('PerfLens CI scope mismatch');
  }

  const baseRevision = header.baseline?.revision;
  const candidateRevision = header.current?.revision;
  const benchmark = header.selection?.benchmark;
  const profiles = parsed.environments.filter(
    (profile) =>
      profile.repositoryId === header.scope.repositoryId &&
      profile.installationId === header.scope.installationId &&
      profile.reviewedHeadSha === header.scope.headSha &&
      profile.benchmark === benchmark &&
      ((profile.side === 'base' && profile.revision === baseRevision) ||
        (profile.side === 'candidate' && profile.revision === candidateRevision)),
  );

  const base = profiles.filter((profile) => profile.side === 'base');
  const candidate = profiles.filter((profile) => profile.side === 'candidate');
  if (base.length > 1 || candidate.length > 1) {
    throw new Error('PerfLens JMH conflicting duplicate environment identity');
  }
  if (base.length !== 1 || candidate.length !== 1) {
    const unavailable =
      'JMH environment fit is unknown because matching profile data is incomplete.';
    return {
      evidenceLevel: header.finding.evidenceLevel,
      evidenceRefs: [],
      card: unavailable,
      summary: unavailable,
    };
  }

  const [baseProfile] = base;
  const [candidateProfile] = candidate;
  if (
    baseProfile?.runtimeId !== candidateProfile?.runtimeId ||
    baseProfile?.harnessId !== candidateProfile?.harnessId ||
    baseProfile?.machineProfileId !== candidateProfile?.machineProfileId
  ) {
    return {
      evidenceLevel: header.finding.evidenceLevel,
      evidenceRefs: [],
      card: mismatchMessage,
      summary: mismatchMessage,
    };
  }

  return delegate(parsed.comparison);
}

/**
 * Gate the private JMH score adapter on independently supplied, matching
 * normalized environment identities. The caller remains responsible for
 * authorizing and binding these identities to the reviewed execution.
 */
export function assessPerfLensJmhEnvironmentFit(input: unknown) {
  return assessWithEnvironmentFit(
    input,
    'JMH score comparison is inconclusive because environment profiles differ.',
    assessPerfLensJmhComparison,
  );
}

/**
 * Gate the private JMH secondary metric adapter on independently supplied,
 * matching normalized environment identities. The caller remains responsible
 * for authorizing and binding these identities to the reviewed execution.
 */
export function assessPerfLensJmhSecondaryEnvironmentFit(input: unknown) {
  return assessWithEnvironmentFit(
    input,
    'JMH secondary metric comparison is inconclusive because environment profiles differ.',
    assessPerfLensJmhSecondaryMetric,
  );
}
