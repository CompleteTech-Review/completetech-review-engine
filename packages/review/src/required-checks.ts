import { z } from 'zod';

const id = z.number().int().positive().safe();
const sha = z.string().regex(/^[0-9a-f]{40}$/u);
// Keep aligned with the GitHub admission reader's isBranchReference contract.
const branchReference = z.string().refine(
  (value) =>
    value.length > 0 &&
    Buffer.byteLength(value) <= 1024 &&
    !/[\ud800-\udfff]/u.test(value) &&
    !Array.from(value).some((character) => {
      const code = character.codePointAt(0)!;
      return code <= 32 || code === 127;
    }) &&
    !/[~^:?*[\\]/u.test(value) &&
    !value.startsWith('-') &&
    value !== 'HEAD' &&
    !value.includes('..') &&
    !value.includes('@{') &&
    !value.endsWith('.') &&
    !value
      .split('/')
      .some((segment) => !segment || segment.startsWith('.') || segment.endsWith('.lock')),
);
const text = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0 && !/[\p{Cc}]/u.test(value));
const runText = (max: number) =>
  z
    .string()
    .refine(
      (value) => value.length > 0 && Array.from(value).length <= max && !value.includes('\0'),
    );
const requirement = z.object({
  context: text,
  integrationId: id.nullable(),
  rulesetId: id,
  rulesetSourceType: text,
  rulesetSource: text,
});
const rules = z.object({
  repositoryId: id,
  baseBranch: branchReference,
  requirements: z.array(requirement),
});
const run = z.object({
  id,
  appId: id,
  name: runText(255),
  headSha: sha,
  status: z.enum(['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending']),
  conclusion: runText(63).nullable(),
});
const inventory = z.object({
  installationId: id,
  repositoryId: id,
  headSha: sha,
  runs: z.array(run).max(1000),
});
const scope = z.object({
  installationId: id,
  repositoryId: id,
  baseBranch: branchReference,
  headSha: sha,
});

export type CheckInventory = Readonly<
  Omit<z.input<typeof inventory>, 'runs'> & { runs: readonly Readonly<z.input<typeof run>>[] }
>;
export type BaseBranchRulesProjection = Readonly<
  Omit<z.input<typeof rules>, 'requirements'> & {
    requirements: readonly Readonly<z.input<typeof requirement>>[];
  }
>;
type Source<T> = Readonly<{ complete: true; value: T } | { complete: false }>;
type CheckStatus = 'passed' | 'failed' | 'pending' | 'missing' | 'unknown';

/** Compare complete trusted reader outputs for an already authorized and current review scope. */
export function assessRequiredChecks(
  target: z.input<typeof scope>,
  rulesSource: Source<BaseBranchRulesProjection>,
  checksSource: Source<CheckInventory>,
): {
  status: 'ready' | 'blocked' | 'pending' | 'unknown';
  checks: { requirement: z.output<typeof requirement>; status: CheckStatus }[];
} {
  const unknown = { status: 'unknown' as const, checks: [] };
  const binding = scope.safeParse(target);
  if (!binding.success || rulesSource?.complete !== true || checksSource?.complete !== true)
    return unknown;
  const parsedRules = rules.safeParse(rulesSource.value);
  const parsedChecks = inventory.safeParse(checksSource.value);
  if (!parsedRules.success || !parsedChecks.success) return unknown;
  const expected = binding.data;
  const requirements = parsedRules.data;
  const observed = parsedChecks.data;
  if (
    requirements.repositoryId !== expected.repositoryId ||
    requirements.baseBranch !== expected.baseBranch ||
    observed.repositoryId !== expected.repositoryId ||
    observed.installationId !== expected.installationId ||
    observed.headSha !== expected.headSha ||
    observed.runs.some(
      (item) =>
        item.headSha !== expected.headSha ||
        (item.status === 'completed') !== (item.conclusion !== null),
    ) ||
    new Set(observed.runs.map((item) => item.id)).size !== observed.runs.length
  )
    return unknown;

  const classify = (item: z.output<typeof run>): CheckStatus => {
    if (item.status !== 'completed') return 'pending';
    if (
      item.conclusion === 'success' ||
      item.conclusion === 'neutral' ||
      item.conclusion === 'skipped'
    )
      return 'passed';
    if (
      ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale'].includes(
        item.conclusion ?? '',
      )
    )
      return 'failed';
    return 'unknown';
  };
  const checks = requirements.requirements.map((entry) => {
    const matches = observed.runs.filter(
      (item) =>
        item.name === entry.context &&
        (entry.integrationId === null || item.appId === entry.integrationId),
    );
    const states = new Set(matches.map(classify));
    const status: CheckStatus =
      matches.length === 0 ? 'missing' : states.size === 1 ? [...states][0]! : 'unknown';
    return { requirement: entry, status };
  });
  const status = checks.some((item) => item.status === 'unknown')
    ? 'unknown'
    : checks.some((item) => item.status === 'missing' || item.status === 'failed')
      ? 'blocked'
      : checks.some((item) => item.status === 'pending')
        ? 'pending'
        : 'ready';
  return { status, checks };
}
