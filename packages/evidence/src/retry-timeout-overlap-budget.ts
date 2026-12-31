/** Offline overlap estimate for caller-normalized work that may outlive a timeout. */
export const RETRY_TIMEOUT_OVERLAP_BUDGET_VERSION = '1.0.0';
const LIMIT = 1_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface RetryTimeoutOverlapSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryTimeoutOverlapAttempt {
  readonly attemptId: string;
  readonly startMs: number;
  /** Omitted means the work lifetime is unknown. */
  readonly workLifetimeMs?: number;
  readonly cancellation?: { readonly status: 'confirmed'; readonly atMs: number };
  readonly source: RetryTimeoutOverlapSource;
}

export interface RetryTimeoutOverlapBudgetInput {
  readonly attempts: readonly RetryTimeoutOverlapAttempt[];
  readonly concurrencyLimit: number;
}

export interface RetryTimeoutOverlapInterval {
  readonly startMs: number;
  readonly endMs: number;
  readonly attemptIds: readonly string[];
  readonly sources: readonly RetryTimeoutOverlapSource[];
}

/** Unknown lifetimes are omitted from the measured lower bound and named explicitly. */
export function assessRetryTimeoutOverlapBudget(input: RetryTimeoutOverlapBudgetInput): {
  readonly version: typeof RETRY_TIMEOUT_OVERLAP_BUDGET_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'within-limit' | 'exceeds-limit' | 'unknown';
  readonly concurrencyLimit: number;
  readonly peakOutstanding: number;
  readonly peakInterval?: RetryTimeoutOverlapInterval;
  readonly firstExceeded?: RetryTimeoutOverlapInterval;
  readonly unknownAttemptIds: readonly string[];
} {
  const invalid = (): never => {
    throw new Error('invalid normalized input');
  };
  const object = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const duration = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const validSource = (value: unknown): value is RetryTimeoutOverlapSource => {
    if (!object(value)) return false;
    return (
      typeof value.repository === 'string' &&
      ID.test(value.repository) &&
      typeof value.revision === 'string' &&
      ID.test(value.revision) &&
      typeof value.path === 'string' &&
      value.path.length > 0 &&
      value.path.length <= 512 &&
      /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
      Number.isSafeInteger(value.line) &&
      (value.line as number) >= 1
    );
  };

  if (
    !object(input) ||
    !Array.isArray(input.attempts) ||
    input.attempts.length > LIMIT ||
    !Number.isSafeInteger(input.concurrencyLimit) ||
    input.concurrencyLimit < 1
  )
    return invalid();

  const seen = new Set<string>();
  const unknownAttemptIds: string[] = [];
  const events = new Map<number, { starts: string[]; ends: string[] }>();
  const sources = new Map<string, RetryTimeoutOverlapSource>();
  const event = (time: number) => {
    let value = events.get(time);
    if (!value) {
      value = { starts: [], ends: [] };
      events.set(time, value);
    }
    return value;
  };

  for (const raw of input.attempts) {
    if (
      !object(raw) ||
      typeof raw.attemptId !== 'string' ||
      !ID.test(raw.attemptId) ||
      seen.has(raw.attemptId) ||
      !duration(raw.startMs) ||
      !validSource(raw.source)
    )
      return invalid();
    seen.add(raw.attemptId);
    const cancellation = raw.cancellation;
    if (
      cancellation !== undefined &&
      (!object(cancellation) ||
        cancellation.status !== 'confirmed' ||
        !duration(cancellation.atMs) ||
        cancellation.atMs < raw.startMs)
    )
      return invalid();
    if (raw.workLifetimeMs !== undefined && !duration(raw.workLifetimeMs)) return invalid();
    const endFromLifetime =
      raw.workLifetimeMs === undefined ? undefined : raw.startMs + raw.workLifetimeMs;
    if (endFromLifetime !== undefined && !Number.isSafeInteger(endFromLifetime)) return invalid();
    if (endFromLifetime === undefined && cancellation === undefined) {
      unknownAttemptIds.push(raw.attemptId);
      continue;
    }
    const endMs =
      cancellation === undefined
        ? endFromLifetime!
        : endFromLifetime === undefined
          ? (cancellation.atMs as number)
          : Math.min(endFromLifetime, cancellation.atMs as number);
    sources.set(raw.attemptId, { ...raw.source });
    if (endMs === raw.startMs) continue;
    event(raw.startMs).starts.push(raw.attemptId);
    event(endMs).ends.push(raw.attemptId);
  }

  const times = [...events.keys()].sort((a, b) => a - b);
  const active = new Set<string>();
  let peakOutstanding = 0;
  let peakInterval: RetryTimeoutOverlapInterval | undefined;
  let firstExceeded: RetryTimeoutOverlapInterval | undefined;
  for (let i = 0; i < times.length; i++) {
    const startMs = times[i]!;
    const current = events.get(startMs)!;
    for (const id of current.ends) active.delete(id);
    for (const id of current.starts) active.add(id);
    const endMs = times[i + 1];
    if (endMs === undefined || endMs <= startMs || active.size === 0) continue;
    const attemptIds = [...active].sort();
    const interval: RetryTimeoutOverlapInterval = {
      startMs,
      endMs,
      attemptIds,
      sources: attemptIds.map((id) => ({ ...sources.get(id)! })),
    };
    if (active.size > peakOutstanding) {
      peakOutstanding = active.size;
      peakInterval = interval;
    }
    if (!firstExceeded && active.size > input.concurrencyLimit) firstExceeded = interval;
  }
  const status = firstExceeded
    ? 'exceeds-limit'
    : unknownAttemptIds.length > 0
      ? 'unknown'
      : 'within-limit';
  return {
    version: RETRY_TIMEOUT_OVERLAP_BUDGET_VERSION,
    evidenceLevel: 'static_tool',
    status,
    concurrencyLimit: input.concurrencyLimit,
    peakOutstanding,
    ...(peakInterval ? { peakInterval } : {}),
    ...(firstExceeded ? { firstExceeded } : {}),
    unknownAttemptIds: unknownAttemptIds.sort(),
  };
}
