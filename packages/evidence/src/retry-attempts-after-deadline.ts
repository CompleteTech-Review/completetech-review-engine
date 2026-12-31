/** Finds retry attempts whose earliest possible start is after a deadline. */
export const RETRY_ATTEMPTS_AFTER_DEADLINE_VERSION = '1.0.0';
const LIMIT = 1_000;

export interface RetryAttemptsAfterDeadlineSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryAttemptsAfterDeadlinePolicy {
  readonly operationId: string;
  readonly source?: RetryAttemptsAfterDeadlineSource;
  /** Minimum work duration for each scheduled attempt, including the first. */
  readonly attemptMinimumMs?: readonly number[];
  /** Minimum mandatory delay between attempts. The maximum is retained as input evidence only. */
  readonly retryDelayBoundsMs?: readonly { readonly min?: number; readonly max?: number }[];
  readonly deadlineMs?: number;
  /** A caller-confirmed successful attempt truncates the schedule (one-based). */
  readonly successfulAttempt?: number;
}

export interface RetryAttemptsAfterDeadlineFinding {
  readonly operationId: string;
  readonly source?: RetryAttemptsAfterDeadlineSource;
  readonly firstUnreachableAttempt: number;
  readonly unreachableSuffixCount: number;
  readonly earliestStartMs: number;
  readonly deadlineMs: number;
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_ATTEMPTS_AFTER_DEADLINE_VERSION;
}

export interface RetryAttemptsAfterDeadlineUnknown {
  readonly operationId: string;
  readonly source?: RetryAttemptsAfterDeadlineSource;
  readonly reason: 'missing-evidence' | 'inconsistent-attempt-count' | 'unsafe-arithmetic';
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_ATTEMPTS_AFTER_DEADLINE_VERSION;
}

export interface RetryAttemptsAfterDeadlineResult {
  readonly version: typeof RETRY_ATTEMPTS_AFTER_DEADLINE_VERSION;
  readonly findings: readonly RetryAttemptsAfterDeadlineFinding[];
  readonly unknown: readonly RetryAttemptsAfterDeadlineUnknown[];
}

export interface RetryAttemptsAfterDeadlineComparison {
  readonly version: typeof RETRY_ATTEMPTS_AFTER_DEADLINE_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly newUnreachableAttempts: readonly {
    readonly operationId: string;
    readonly attempt: number;
    readonly before: RetryAttemptsAfterDeadlineFinding | null;
    readonly after: RetryAttemptsAfterDeadlineFinding;
  }[];
  readonly unknown: readonly string[];
}

const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
function invalid(): never {
  throw new Error('invalid normalized input');
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function duration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function validSource(value: unknown): value is RetryAttemptsAfterDeadlineSource {
  if (!object(value)) return false;
  return (
    typeof value.repository === 'string' &&
    ID.test(value.repository) &&
    typeof value.revision === 'string' &&
    ID.test(value.revision) &&
    typeof value.path === 'string' &&
    value.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}
function sort<T extends { operationId: string }>(items: T[]): T[] {
  return items.sort((a, b) =>
    a.operationId < b.operationId ? -1 : a.operationId > b.operationId ? 1 : 0,
  );
}

/** Uses caller-normalized minimum durations only; never estimates live retry timing. */
export function findRetryAttemptsAfterDeadline(
  policies: readonly RetryAttemptsAfterDeadlinePolicy[],
): RetryAttemptsAfterDeadlineResult {
  if (!Array.isArray(policies) || policies.length > LIMIT) return invalid();
  const seen = new Set<string>();
  const findings: RetryAttemptsAfterDeadlineFinding[] = [];
  const unknown: RetryAttemptsAfterDeadlineUnknown[] = [];
  for (const policy of policies) {
    if (
      !object(policy) ||
      typeof policy.operationId !== 'string' ||
      !ID.test(policy.operationId) ||
      seen.has(policy.operationId)
    )
      return invalid();
    const item = policy as unknown as RetryAttemptsAfterDeadlinePolicy;
    seen.add(item.operationId);
    if (item.source !== undefined && !validSource(item.source)) return invalid();
    const mins = item.attemptMinimumMs;
    const delays = item.retryDelayBoundsMs;
    if (mins !== undefined && (!Array.isArray(mins) || mins.length > LIMIT)) return invalid();
    if (delays !== undefined && (!Array.isArray(delays) || delays.length > LIMIT)) return invalid();
    for (const delay of delays ?? []) {
      if (!object(delay)) return invalid();
      if (
        (delay.min !== undefined && !duration(delay.min)) ||
        (delay.max !== undefined && !duration(delay.max)) ||
        (delay.min !== undefined && delay.max !== undefined && delay.min > delay.max)
      )
        return invalid();
    }
    const base = {
      operationId: item.operationId,
      ...(item.source ? { source: { ...item.source } } : {}),
      evidenceLevel: 'static_tool' as const,
      validatorVersion:
        RETRY_ATTEMPTS_AFTER_DEADLINE_VERSION as typeof RETRY_ATTEMPTS_AFTER_DEADLINE_VERSION,
    };
    const markUnknown = (reason: RetryAttemptsAfterDeadlineUnknown['reason']) =>
      unknown.push({ ...base, reason });
    if (!item.source || !mins || mins.length === 0 || !duration(item.deadlineMs)) {
      markUnknown('missing-evidence');
      continue;
    }
    if (mins.some((value) => !duration(value))) return invalid();
    if (!delays || mins.length !== delays.length + 1) {
      markUnknown('inconsistent-attempt-count');
      continue;
    }
    const success = item.successfulAttempt;
    if (
      success !== undefined &&
      (typeof success !== 'number' ||
        !Number.isSafeInteger(success) ||
        success < 1 ||
        success > mins.length)
    )
      return invalid();
    const count: number = success ?? mins.length;
    let start = 0;
    let unreachable: number | undefined;
    for (let index = 0; index < count; index++) {
      if (start > item.deadlineMs) {
        unreachable = index + 1;
        break;
      }
      if (index + 1 < count) {
        const afterWork = start + mins[index]!;
        const minDelay = delays[index]!.min;
        if (!duration(minDelay)) {
          markUnknown('missing-evidence');
          unreachable = undefined;
          break;
        }
        const nextStart = afterWork + minDelay;
        if (!Number.isSafeInteger(afterWork) || !Number.isSafeInteger(nextStart)) {
          markUnknown('unsafe-arithmetic');
          unreachable = undefined;
          break;
        }
        start = nextStart;
      }
    }
    if (unreachable !== undefined)
      findings.push({
        ...base,
        firstUnreachableAttempt: unreachable,
        unreachableSuffixCount: count - unreachable + 1,
        earliestStartMs: start,
        deadlineMs: item.deadlineMs,
      });
  }
  return {
    version: RETRY_ATTEMPTS_AFTER_DEADLINE_VERSION,
    findings: sort(findings),
    unknown: sort(unknown),
  };
}

/** Highlights newly unreachable attempt numbers for explicitly retained operations. */
export function compareRetryAttemptsAfterDeadline(
  before: readonly RetryAttemptsAfterDeadlinePolicy[],
  after: readonly RetryAttemptsAfterDeadlinePolicy[],
  retainedOperationIds: readonly string[],
): RetryAttemptsAfterDeadlineComparison {
  if (!Array.isArray(retainedOperationIds) || retainedOperationIds.length > LIMIT) return invalid();
  const retained = new Set<string>();
  for (const id of retainedOperationIds)
    if (typeof id !== 'string' || !ID.test(id) || retained.has(id)) return invalid();
    else retained.add(id);
  const beforeResult = findRetryAttemptsAfterDeadline(before);
  const afterResult = findRetryAttemptsAfterDeadline(after);
  const beforeById = new Map(
    beforeResult.findings.map((finding) => [finding.operationId, finding]),
  );
  const afterById = new Map(afterResult.findings.map((finding) => [finding.operationId, finding]));
  const beforeUnknown = new Set(beforeResult.unknown.map((item) => item.operationId));
  const afterUnknown = new Set(afterResult.unknown.map((item) => item.operationId));
  const newUnreachableAttempts: RetryAttemptsAfterDeadlineComparison['newUnreachableAttempts'][number][] =
    [];
  const unknown: string[] = [];
  for (const id of [...retained].sort()) {
    const prior = beforeById.get(id) ?? null;
    const current = afterById.get(id);
    if (beforeUnknown.has(id) || afterUnknown.has(id) || !current) {
      if (afterUnknown.has(id) || beforeUnknown.has(id)) unknown.push(id);
      continue;
    }
    for (
      let attempt = current.firstUnreachableAttempt;
      attempt <= current.firstUnreachableAttempt + current.unreachableSuffixCount - 1;
      attempt++
    )
      if (
        !prior ||
        attempt < prior.firstUnreachableAttempt ||
        attempt >= prior.firstUnreachableAttempt + prior.unreachableSuffixCount
      )
        newUnreachableAttempts.push({ operationId: id, attempt, before: prior, after: current });
  }
  newUnreachableAttempts.sort(
    (a, b) => a.operationId.localeCompare(b.operationId) || a.attempt - b.attempt,
  );
  return {
    version: RETRY_ATTEMPTS_AFTER_DEADLINE_VERSION,
    evidenceLevel: 'static_tool',
    newUnreachableAttempts,
    unknown,
  };
}
