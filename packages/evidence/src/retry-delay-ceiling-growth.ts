/** Static comparison of caller-normalized maximum retry delays. */
import {
  assessRetryTimeEnvelopes,
  type RetryTimeEnvelopeCheck,
  type RetryTimeEnvelopePolicy,
  type RetryTimeSource,
} from './retry-time-envelope.js';

export const RETRY_DELAY_CEILING_GROWTH_VERSION = '1.0.0';

export interface IdentifiedRetryDelayPolicy extends RetryTimeEnvelopePolicy {
  readonly policyId: string;
}

export interface RetryDelayPolicySnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: boolean;
  readonly policies: readonly IdentifiedRetryDelayPolicy[];
}

export interface RetryDelayCeilingGrowthInput {
  readonly before: RetryDelayPolicySnapshot;
  readonly after: RetryDelayPolicySnapshot;
  /** Policy IDs explicitly matched by the caller between snapshots. */
  readonly matchedPolicyIds: readonly string[];
}

export interface RetryDelayCeilingGrowth {
  readonly policyId: string;
  readonly beforeMs: number;
  readonly afterMs: number;
}

export interface RetryDelayCeilingAssessment {
  readonly policyId: string;
  readonly before: RetryTimeEnvelopeCheck | null;
  readonly after: RetryTimeEnvelopeCheck | null;
  readonly reason?:
    | 'unmatched-policy'
    | 'incompatible-source'
    | 'incomplete-snapshot'
    | 'missing-evidence'
    | 'inconsistent-attempt-count'
    | 'unsafe-arithmetic';
}

export interface RetryDelayCeilingGrowthResult {
  readonly version: typeof RETRY_DELAY_CEILING_GROWTH_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'static_tool';
  readonly growth: readonly RetryDelayCeilingGrowth[];
  readonly unassessable: readonly RetryDelayCeilingAssessment[];
}

const LIMIT = 1_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

function invalid(): never {
  throw new Error('invalid normalized input');
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sorted<T extends { policyId: string }>(items: T[]): T[] {
  return items.sort((a, b) => (a.policyId < b.policyId ? -1 : a.policyId > b.policyId ? 1 : 0));
}

function sameBinding(before?: RetryTimeSource, after?: RetryTimeSource): boolean {
  return (
    !!before && !!after && before.repository === after.repository && before.path === after.path
  );
}

function ceiling(
  policy: IdentifiedRetryDelayPolicy,
):
  | { readonly value: number }
  | { readonly reason: 'missing-evidence' | 'inconsistent-attempt-count' | 'unsafe-arithmetic' } {
  const attempts = policy.totalAttempts;
  const bounds = policy.retryDelayBoundsMs;
  if (!Number.isSafeInteger(attempts) || (attempts as number) < 1 || !bounds)
    return { reason: 'missing-evidence' };
  if (bounds.length !== (attempts as number) - 1) return { reason: 'inconsistent-attempt-count' };
  let maximum = 0;
  for (const bound of bounds) {
    if (!bound || typeof bound !== 'object' || Array.isArray(bound) || bound.max === undefined)
      return { reason: 'missing-evidence' };
    if (!Number.isSafeInteger(bound.max) || (bound.max as number) < 0)
      return { reason: 'unsafe-arithmetic' };
    maximum = Math.max(maximum, bound.max as number);
  }
  return { value: maximum };
}

/** Compares supplied per-retry bounds without inferring a backoff formula or executing retries. */
export function compareRetryDelayCeilingGrowth(
  input: RetryDelayCeilingGrowthInput,
): RetryDelayCeilingGrowthResult {
  if (!object(input) || !Array.isArray(input.matchedPolicyIds)) return invalid();
  const normalize = (snapshot: unknown): Map<string, IdentifiedRetryDelayPolicy> => {
    if (
      !object(snapshot) ||
      typeof snapshot.repository !== 'string' ||
      !ID.test(snapshot.repository) ||
      typeof snapshot.revision !== 'string' ||
      !ID.test(snapshot.revision) ||
      typeof snapshot.complete !== 'boolean' ||
      !Array.isArray(snapshot.policies) ||
      snapshot.policies.length > LIMIT
    )
      return invalid();
    const policies = new Map<string, IdentifiedRetryDelayPolicy>();
    for (const candidate of snapshot.policies) {
      if (
        !object(candidate) ||
        typeof candidate.policyId !== 'string' ||
        !ID.test(candidate.policyId) ||
        policies.has(candidate.policyId)
      )
        return invalid();
      if (
        candidate.source !== undefined &&
        (!object(candidate.source) ||
          candidate.source.repository !== snapshot.repository ||
          candidate.source.revision !== snapshot.revision)
      )
        return invalid();
      if (candidate.retryDelayBoundsMs !== undefined) {
        if (
          !Array.isArray(candidate.retryDelayBoundsMs) ||
          candidate.retryDelayBoundsMs.length > LIMIT
        )
          return invalid();
        for (const bound of candidate.retryDelayBoundsMs) if (!object(bound)) return invalid();
      }
      policies.set(candidate.policyId, candidate as unknown as IdentifiedRetryDelayPolicy);
    }
    return policies;
  };

  const beforePolicies = normalize(input.before);
  const afterPolicies = normalize(input.after);
  if (
    input.before.repository !== input.after.repository ||
    input.before.revision === input.after.revision ||
    input.matchedPolicyIds.length > LIMIT
  )
    return invalid();
  const matched = new Set<string>();
  for (const id of input.matchedPolicyIds) {
    if (typeof id !== 'string' || !ID.test(id) || matched.has(id)) return invalid();
    matched.add(id);
  }

  const check = (policy: IdentifiedRetryDelayPolicy): RetryTimeEnvelopeCheck =>
    assessRetryTimeEnvelopes([
      {
        ...(policy.source ? { source: policy.source } : {}),
        ...(policy.totalAttempts !== undefined ? { totalAttempts: policy.totalAttempts } : {}),
        perAttemptMs: 0,
        ...(policy.retryDelayBoundsMs ? { retryDelayBoundsMs: policy.retryDelayBoundsMs } : {}),
        deadlineMs: 0,
      },
    ]).checks[0]!;
  const beforeChecks = new Map<string, RetryTimeEnvelopeCheck>();
  const afterChecks = new Map<string, RetryTimeEnvelopeCheck>();
  for (const [id, policy] of beforePolicies) beforeChecks.set(id, check(policy));
  for (const [id, policy] of afterPolicies) afterChecks.set(id, check(policy));

  const growth: RetryDelayCeilingGrowth[] = [];
  const unassessable: RetryDelayCeilingAssessment[] = [];
  for (const policyId of [...matched].sort()) {
    const beforePolicy = beforePolicies.get(policyId);
    const afterPolicy = afterPolicies.get(policyId);
    const before = beforeChecks.get(policyId) ?? null;
    const after = afterChecks.get(policyId) ?? null;
    const assessment = (reason: NonNullable<RetryDelayCeilingAssessment['reason']>) =>
      unassessable.push({ policyId, before, after, reason });
    if (!input.before.complete || !input.after.complete) {
      assessment('incomplete-snapshot');
      continue;
    }
    if (!beforePolicy || !afterPolicy) {
      assessment('unmatched-policy');
      continue;
    }
    if (!sameBinding(before?.source, after?.source)) {
      assessment('incompatible-source');
      continue;
    }
    const beforeCeiling = ceiling(beforePolicy);
    const afterCeiling = ceiling(afterPolicy);
    if ('reason' in beforeCeiling || 'reason' in afterCeiling) {
      const reason =
        ('reason' in beforeCeiling && beforeCeiling.reason) ||
        ('reason' in afterCeiling && afterCeiling.reason);
      assessment(reason || 'missing-evidence');
      continue;
    }
    if (afterCeiling.value > beforeCeiling.value)
      growth.push({ policyId, beforeMs: beforeCeiling.value, afterMs: afterCeiling.value });
  }
  return {
    version: RETRY_DELAY_CEILING_GROWTH_VERSION,
    status: input.before.complete && input.after.complete ? 'complete' : 'inconclusive',
    evidenceLevel: 'static_tool',
    growth: sorted(growth),
    unassessable: sorted(unassessable),
  };
}
