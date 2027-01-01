/** Offline comparison of explicit cumulative retry sleep allowances. */
export const RETRY_BACKOFF_SLEEP_BUDGET_VERSION = '1.0.0';
const LIMIT = 1_000;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
type RetryBackoffSleepBudgetInconclusiveReason =
  | 'missing-policy'
  | 'missing-evidence'
  | 'inconsistent-attempt-count'
  | 'invalid-interval'
  | 'unsafe-arithmetic';

export interface RetryBackoffSleepBudgetSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryBackoffSleepBudgetPolicy {
  readonly id: string;
  readonly source?: RetryBackoffSleepBudgetSource;
  readonly retainedOperations: readonly string[];
  readonly errorClasses: readonly string[];
  /** Explicit total cumulative retry sleep allowance, in milliseconds. */
  readonly sleepAllowanceMs?: number;
  /** One inclusive normalized interval for each retry, not including the initial attempt. */
  readonly retryDelayBoundsMs?: readonly { readonly min?: number; readonly max?: number }[];
}

export interface RetryBackoffSleepBudgetSnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: true;
  readonly policies: readonly RetryBackoffSleepBudgetPolicy[];
}

export type RetryBackoffSleepBudgetDiagnostic =
  | {
      readonly status: 'compared';
      readonly policyId: string;
      readonly sources: readonly RetryBackoffSleepBudgetSource[];
      readonly retainedOperations: {
        readonly before: readonly string[];
        readonly after: readonly string[];
      };
      readonly errorClasses: {
        readonly before: readonly string[];
        readonly after: readonly string[];
      };
      readonly before: RetryBackoffSleepWitness;
      readonly after: RetryBackoffSleepWitness;
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_BACKOFF_SLEEP_BUDGET_VERSION;
    }
  | {
      readonly status: 'inconclusive';
      readonly policyId?: string;
      readonly reason:
        | 'missing-policy'
        | 'missing-evidence'
        | 'inconsistent-attempt-count'
        | 'invalid-interval'
        | 'unsafe-arithmetic';
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_BACKOFF_SLEEP_BUDGET_VERSION;
    };

export interface RetryBackoffSleepWitness {
  readonly sleepAllowanceMs: number;
  readonly earliestMayExhaustAttempt: number | null;
  readonly mayExhaustWaitMs?: number;
  readonly earliestMustExhaustAttempt: number | null;
  readonly mustExhaustWaitMs?: number;
  readonly minimumCumulativeWaitMs: number;
  readonly maximumCumulativeWaitMs: number;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const duration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && IDENTIFIER.test(value);

function validSource(value: unknown): value is RetryBackoffSleepBudgetSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryBackoffSleepBudgetSource;
  return (
    identifier(source.repository) &&
    identifier(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validateSnapshot(value: unknown): RetryBackoffSleepBudgetSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const snapshot = value as RetryBackoffSleepBudgetSnapshot;
  if (
    !identifier(snapshot.repository) ||
    !identifier(snapshot.revision) ||
    snapshot.complete !== true ||
    !Array.isArray(snapshot.policies) ||
    snapshot.policies.length > LIMIT
  )
    return invalid();
  const ids = new Set<string>();
  for (const policy of snapshot.policies) {
    if (
      !policy ||
      typeof policy !== 'object' ||
      Array.isArray(policy) ||
      !identifier(policy.id) ||
      !Array.isArray(policy.retainedOperations) ||
      policy.retainedOperations.length > LIMIT ||
      !policy.retainedOperations.every(identifier) ||
      new Set(policy.retainedOperations).size !== policy.retainedOperations.length ||
      !Array.isArray(policy.errorClasses) ||
      policy.errorClasses.length > LIMIT ||
      !policy.errorClasses.every(identifier) ||
      new Set(policy.errorClasses).size !== policy.errorClasses.length ||
      (policy.source !== undefined && !validSource(policy.source)) ||
      (policy.source &&
        (policy.source.repository !== snapshot.repository ||
          policy.source.revision !== snapshot.revision))
    )
      return invalid();
    if (ids.has(policy.id)) return invalid();
    ids.add(policy.id);
    if (
      policy.retryDelayBoundsMs !== undefined &&
      (!Array.isArray(policy.retryDelayBoundsMs) || policy.retryDelayBoundsMs.length > LIMIT)
    )
      return invalid();
    for (const bound of policy.retryDelayBoundsMs ?? [])
      if (!bound || typeof bound !== 'object' || Array.isArray(bound)) return invalid();
  }
  return snapshot;
}

function assess(
  policy: RetryBackoffSleepBudgetPolicy,
): RetryBackoffSleepWitness | RetryBackoffSleepBudgetInconclusiveReason {
  const delays = policy.retryDelayBoundsMs;
  if (
    !policy.source ||
    !duration(policy.sleepAllowanceMs) ||
    !delays ||
    delays.some((bound) => !duration(bound.min) || !duration(bound.max))
  )
    return 'missing-evidence';
  if (delays.some((bound) => bound.min! > bound.max!)) return 'invalid-interval';
  let minimumCumulativeWaitMs = 0;
  let maximumCumulativeWaitMs = 0;
  let earliestMayExhaustAttempt: number | null = null;
  let earliestMustExhaustAttempt: number | null = null;
  let mayExhaustWaitMs: number | undefined;
  let mustExhaustWaitMs: number | undefined;
  for (let retry = 0; retry < delays.length; retry++) {
    const min = minimumCumulativeWaitMs + delays[retry]!.min!;
    const max = maximumCumulativeWaitMs + delays[retry]!.max!;
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) return 'unsafe-arithmetic';
    minimumCumulativeWaitMs = min;
    maximumCumulativeWaitMs = max;
    if (earliestMayExhaustAttempt === null && max > policy.sleepAllowanceMs) {
      earliestMayExhaustAttempt = retry + 2;
      mayExhaustWaitMs = max;
    }
    if (earliestMustExhaustAttempt === null && min > policy.sleepAllowanceMs) {
      earliestMustExhaustAttempt = retry + 2;
      mustExhaustWaitMs = min;
    }
  }
  return {
    sleepAllowanceMs: policy.sleepAllowanceMs,
    earliestMayExhaustAttempt,
    ...(mayExhaustWaitMs !== undefined ? { mayExhaustWaitMs } : {}),
    earliestMustExhaustAttempt,
    ...(mustExhaustWaitMs !== undefined ? { mustExhaustWaitMs } : {}),
    minimumCumulativeWaitMs,
    maximumCumulativeWaitMs,
  };
}

/** Compare complete caller-normalized snapshots; callers bind records to reviewed revisions. */
export function compareRetryBackoffSleepBudgets(input: {
  readonly before: RetryBackoffSleepBudgetSnapshot;
  readonly after: RetryBackoffSleepBudgetSnapshot;
}): {
  readonly validatorVersion: typeof RETRY_BACKOFF_SLEEP_BUDGET_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryBackoffSleepBudgetDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  if (before.repository !== after.repository || before.revision === after.revision)
    return invalid();
  const previous = new Map(before.policies.map((policy) => [policy.id, policy]));
  const current = new Map(after.policies.map((policy) => [policy.id, policy]));
  const diagnostics: RetryBackoffSleepBudgetDiagnostic[] = [];
  const inconclusive = (reason: RetryBackoffSleepBudgetInconclusiveReason, policyId?: string) =>
    diagnostics.push({
      status: 'inconclusive',
      ...(policyId ? { policyId } : {}),
      reason,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_SLEEP_BUDGET_VERSION,
    });
  const identities = [...new Set([...previous.keys(), ...current.keys()])].sort((a, b) =>
    a.localeCompare(b),
  );
  for (const policyId of identities) {
    const head = current.get(policyId);
    const base = previous.get(policyId);
    if (!base || !head) {
      inconclusive('missing-policy', policyId);
      continue;
    }
    const beforeWitness = assess(base);
    const afterWitness = assess(head);
    if (typeof beforeWitness === 'string') {
      inconclusive(beforeWitness, policyId);
      continue;
    }
    if (typeof afterWitness === 'string') {
      inconclusive(afterWitness, policyId);
      continue;
    }
    diagnostics.push({
      status: 'compared',
      policyId,
      sources: [base.source!, head.source!].map((source) => ({ ...source })),
      retainedOperations: {
        before: [...base.retainedOperations].sort(),
        after: [...head.retainedOperations].sort(),
      },
      errorClasses: { before: [...base.errorClasses].sort(), after: [...head.errorClasses].sort() },
      before: beforeWitness,
      after: afterWitness,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_SLEEP_BUDGET_VERSION,
    });
  }
  return {
    validatorVersion: RETRY_BACKOFF_SLEEP_BUDGET_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
