/** Offline comparison of normalized Borg keep-last settings against caller minimums. */
export const BORG_PRUNE_MINIMUM_COUNT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;

export type BorgKeepLast =
  | { readonly kind: 'count'; readonly value: number }
  | { readonly kind: 'unlimited' }
  | { readonly kind: 'unknown' };

export interface BorgPrunePolicy {
  readonly repository: string;
  /** Exact normalized archive selection identity, not a pattern to interpret here. */
  readonly archiveSelector: string;
  readonly keepLast: BorgKeepLast;
}

export interface BorgPruneMinimumRequirement {
  readonly repository: string;
  readonly archiveSelector: string;
  readonly minimumCount: number;
}

export interface BorgPruneMinimumCountInput {
  readonly inventoryComplete: boolean;
  readonly requirements: readonly BorgPruneMinimumRequirement[];
  readonly previousPolicies: readonly BorgPrunePolicy[];
  readonly proposedPolicies: readonly BorgPrunePolicy[];
}

export type BorgPruneMinimumStatus =
  'unchanged' | 'reduced-below-minimum' | 'already-below-minimum' | 'unknown';

export type BorgPruneUncertaintyReason =
  | 'ambiguous-previous-policy'
  | 'ambiguous-proposed-policy'
  | 'incomplete-inventory'
  | 'missing-previous-policy'
  | 'missing-proposed-policy'
  | 'unknown-previous-count'
  | 'unknown-proposed-count';

export interface BorgPruneMinimumAssessment {
  readonly repository: string;
  readonly archiveSelector: string;
  readonly minimumCount: number;
  readonly status: BorgPruneMinimumStatus;
  readonly previousRetention?: 'unlimited' | 'count';
  readonly proposedRetention?: 'unlimited' | 'count';
  readonly previousCount?: number;
  readonly proposedCount?: number;
  readonly uncertaintyReasons: readonly BorgPruneUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface BorgPruneMinimumFinding {
  readonly repository: string;
  readonly archiveSelector: string;
  readonly minimumCount: number;
  readonly previousCount: number;
  readonly proposedCount: number;
  readonly summary: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface BorgPruneMinimumCountReport {
  readonly checkerVersion: typeof BORG_PRUNE_MINIMUM_COUNT_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly assessments: readonly BorgPruneMinimumAssessment[];
  readonly findings: readonly BorgPruneMinimumFinding[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Only exact repository and normalized archive-selector identities are compared; selector semantics are not evaluated.',
  'Only explicit keep-last counts and explicit unlimited settings are interpreted. Other Borg retention rules and interactions are not inferred.',
  'The result describes a change in configured guaranteed count, not which archives Borg would delete or the contents of a future archive set.',
  'No Borg command, repository, archive listing, or live configuration is accessed; all evidence remains model_inferred.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) if (!(i in value)) return false;
  return true;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+/*=-]{0,255}$/.test(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function scope(repository: string, selector: string): string {
  return JSON.stringify([repository, selector]);
}

function normalizePolicy(value: unknown): BorgPrunePolicy {
  if (
    !isRecord(value) ||
    !isId(value.repository) ||
    !isId(value.archiveSelector) ||
    !isRecord(value.keepLast)
  )
    fail();
  let keepLast: BorgKeepLast;
  if (value.keepLast.kind === 'unlimited' || value.keepLast.kind === 'unknown') {
    if (Object.keys(value.keepLast).some((key) => key !== 'kind')) fail();
    keepLast = { kind: value.keepLast.kind };
  } else if (
    value.keepLast.kind === 'count' &&
    Number.isSafeInteger(value.keepLast.value) &&
    (value.keepLast.value as number) >= 0
  ) {
    keepLast = { kind: 'count', value: value.keepLast.value as number };
  } else fail();
  return { repository: value.repository, archiveSelector: value.archiveSelector, keepLast };
}

function normalizePolicies(values: readonly unknown[]): Map<string, BorgPrunePolicy[]> {
  const policies = new Map<string, BorgPrunePolicy[]>();
  for (const value of values) {
    const policy = normalizePolicy(value);
    const key = scope(policy.repository, policy.archiveSelector);
    const current = policies.get(key);
    if (current) current.push(policy);
    else policies.set(key, [policy]);
  }
  return policies;
}

function resolvedCount(policy: BorgPrunePolicy): number | 'unlimited' | undefined {
  if (policy.keepLast.kind === 'unknown') return undefined;
  return policy.keepLast.kind === 'unlimited' ? 'unlimited' : policy.keepLast.value;
}

/** Compares explicit keep-last protection for exact matching normalized archive sets. */
export function reviewBorgPruneMinimumCount(
  input: BorgPruneMinimumCountInput,
): BorgPruneMinimumCountReport {
  if (!isRecord(input) || typeof input.inventoryComplete !== 'boolean') fail();
  if (
    !isDenseArray(input.requirements) ||
    !isDenseArray(input.previousPolicies) ||
    !isDenseArray(input.proposedPolicies)
  )
    fail();
  if (
    input.requirements.length > ITEM_LIMIT ||
    input.previousPolicies.length > ITEM_LIMIT ||
    input.proposedPolicies.length > ITEM_LIMIT
  )
    fail();

  const requirements = new Map<string, BorgPruneMinimumRequirement>();
  for (const item of input.requirements) {
    if (
      !isRecord(item) ||
      !isId(item.repository) ||
      !isId(item.archiveSelector) ||
      !Number.isSafeInteger(item.minimumCount) ||
      (item.minimumCount as number) < 1
    )
      fail();
    const key = scope(item.repository, item.archiveSelector);
    if (requirements.has(key)) fail();
    requirements.set(key, {
      repository: item.repository,
      archiveSelector: item.archiveSelector,
      minimumCount: item.minimumCount as number,
    });
  }
  const previous = normalizePolicies(input.previousPolicies);
  const proposed = normalizePolicies(input.proposedPolicies);
  const assessments = [...requirements]
    .sort(([a], [b]) => compareText(a, b))
    .map(([key, requirement]): BorgPruneMinimumAssessment => {
      const reasons = new Set<BorgPruneUncertaintyReason>();
      const before = previous.get(key) ?? [];
      const after = proposed.get(key) ?? [];
      if (!input.inventoryComplete) reasons.add('incomplete-inventory');
      if (before.length === 0) reasons.add('missing-previous-policy');
      if (after.length === 0) reasons.add('missing-proposed-policy');
      if (before.length > 1) reasons.add('ambiguous-previous-policy');
      if (after.length > 1) reasons.add('ambiguous-proposed-policy');
      const oldValue = before.length === 1 ? resolvedCount(before[0]!) : undefined;
      const newValue = after.length === 1 ? resolvedCount(after[0]!) : undefined;
      if (before.length === 1 && oldValue === undefined) reasons.add('unknown-previous-count');
      if (after.length === 1 && newValue === undefined) reasons.add('unknown-proposed-count');
      const sortedReasons = [...reasons].sort(compareText) as BorgPruneUncertaintyReason[];
      const known = sortedReasons.length === 0 && oldValue !== undefined && newValue !== undefined;
      const oldBelow = typeof oldValue === 'number' && oldValue < requirement.minimumCount;
      const newBelow = typeof newValue === 'number' && newValue < requirement.minimumCount;
      const status: BorgPruneMinimumStatus = !known
        ? 'unknown'
        : !oldBelow && newBelow
          ? 'reduced-below-minimum'
          : oldBelow && newBelow
            ? 'already-below-minimum'
            : 'unchanged';
      return {
        repository: requirement.repository,
        archiveSelector: requirement.archiveSelector,
        minimumCount: requirement.minimumCount,
        status,
        ...(oldValue === undefined
          ? {}
          : {
              previousRetention:
                oldValue === 'unlimited' ? ('unlimited' as const) : ('count' as const),
              ...(oldValue === 'unlimited' ? {} : { previousCount: oldValue }),
            }),
        ...(newValue === undefined
          ? {}
          : {
              proposedRetention:
                newValue === 'unlimited' ? ('unlimited' as const) : ('count' as const),
              ...(newValue === 'unlimited' ? {} : { proposedCount: newValue }),
            }),
        uncertaintyReasons: sortedReasons,
        evidenceLevel: 'model_inferred',
      };
    });
  const findings = assessments
    .filter((item) => item.status === 'reduced-below-minimum')
    .map((item) => ({
      repository: item.repository,
      archiveSelector: item.archiveSelector,
      minimumCount: item.minimumCount,
      previousCount: item.previousCount!,
      proposedCount: item.proposedCount!,
      summary: `Explicit keep-last protection for repository ${item.repository} and archive selector ${item.archiveSelector} falls from ${item.previousCount} to ${item.proposedCount}, below the required minimum ${item.minimumCount}.`,
      evidenceLevel: 'model_inferred' as const,
    }));
  return {
    checkerVersion: BORG_PRUNE_MINIMUM_COUNT_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    inventoryComplete: input.inventoryComplete,
    assessments,
    findings,
    limitations: [...LIMITATIONS],
  };
}
