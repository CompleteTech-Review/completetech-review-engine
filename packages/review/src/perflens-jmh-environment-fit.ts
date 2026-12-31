import { z } from 'zod';
import { assessPerfLensJmhComparison } from './perflens-jmh-comparisons.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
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

/**
 * Gate the private JMH score adapter on independently supplied, matching
 * normalized environment identities. The caller remains responsible for
 * authorizing and binding these identities to the reviewed execution.
 */
export function assessPerfLensJmhEnvironmentFit(input: unknown) {
  const parsed = inputSchema.parse(input);
  const comparison = parsed.comparison as {
    scope?: { repositoryId?: number; installationId?: number; headSha?: string };
    selection?: { benchmark?: string };
    baseline?: { revision?: string };
    current?: { revision?: string };
    complete?: boolean;
    finding?: { evidenceLevel?: string };
  };
  const baseRevision = comparison.baseline?.revision;
  const candidateRevision = comparison.current?.revision;
  const benchmark = comparison.selection?.benchmark;
  const profiles = parsed.environments.filter(
    (profile) =>
      profile.repositoryId === comparison.scope?.repositoryId &&
      profile.installationId === comparison.scope?.installationId &&
      profile.reviewedHeadSha === comparison.scope?.headSha &&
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
    const level = comparison.finding?.evidenceLevel;
    if (!level) throw new Error('PerfLens JMH missing finding evidence level');
    const unavailable =
      'JMH environment fit is unknown because matching profile data is incomplete.';
    return {
      evidenceLevel: level,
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
    const level = comparison.finding?.evidenceLevel;
    if (!level) throw new Error('PerfLens JMH missing finding evidence level');
    const mismatch = 'JMH score comparison is inconclusive because environment profiles differ.';
    return { evidenceLevel: level, evidenceRefs: [], card: mismatch, summary: mismatch };
  }

  return assessPerfLensJmhComparison(comparison);
}
