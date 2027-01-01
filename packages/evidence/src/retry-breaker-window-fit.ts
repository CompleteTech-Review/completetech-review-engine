/** Static comparison of explicit retry offsets with caller-declared breaker windows. */
export const RETRY_BREAKER_WINDOW_FIT_VERSION = '1.0.0';
const LIMIT = 1_000;

export interface RetryBreakerWindow {
  readonly scope: string;
  readonly openedAtMs: number;
  /** First timestamp at which the breaker is no longer known open. */
  readonly reopenedAtMs: number;
}

export interface RetryBreakerAttempt {
  readonly id: string;
  readonly scope: string;
  /** Explicit offset from the normalized schedule origin; absent means unobserved. */
  readonly offsetMs?: number;
  readonly kind: 'initial' | 'retry';
  /** A half-open observation is uncertain unless the caller classifies it eligible. */
  readonly classification?: 'eligible' | 'half-open' | 'ineligible';
}

export interface RetryBreakerWindowFitInput {
  readonly windows: readonly RetryBreakerWindow[];
  readonly attempts: readonly RetryBreakerAttempt[];
}

export interface RetryBreakerWindowFitMatch {
  readonly scope: string;
  readonly window: { readonly openedAtMs: number; readonly reopenedAtMs: number };
  readonly retryIds: readonly string[];
  readonly firstLaterEligibleAttempt?: { readonly id: string; readonly offsetMs: number };
  readonly laterAttemptUncertain?: { readonly id: string; readonly offsetMs: number };
}

export function assessRetryBreakerWindowFit(input: RetryBreakerWindowFitInput): {
  readonly validatorVersion: typeof RETRY_BREAKER_WINDOW_FIT_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'fit' | 'retries-in-open-window' | 'unknown';
  readonly matches: readonly RetryBreakerWindowFitMatch[];
  readonly missingTimingAttemptIds: readonly string[];
} {
  const invalid = (): never => {
    throw new Error('invalid normalized input');
  };
  const object = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const identifier = (value: unknown): value is string =>
    typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
  const offset = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  if (
    !object(input) ||
    !Array.isArray(input.windows) ||
    !Array.isArray(input.attempts) ||
    input.windows.length > LIMIT ||
    input.attempts.length > LIMIT
  )
    return invalid();

  const windowsByScope = new Map<string, { openedAtMs: number; reopenedAtMs: number }[]>();
  for (const window of input.windows) {
    if (
      !object(window) ||
      !identifier(window.scope) ||
      !offset(window.openedAtMs) ||
      !offset(window.reopenedAtMs) ||
      window.reopenedAtMs <= window.openedAtMs
    )
      return invalid();
    const windows = windowsByScope.get(window.scope) ?? [];
    windows.push({ openedAtMs: window.openedAtMs, reopenedAtMs: window.reopenedAtMs });
    windowsByScope.set(window.scope, windows);
  }
  for (const [scope, windows] of windowsByScope) {
    windows.sort((a, b) => a.openedAtMs - b.openedAtMs || a.reopenedAtMs - b.reopenedAtMs);
    const merged: typeof windows = [];
    for (const window of windows) {
      const previous = merged[merged.length - 1];
      if (previous && window.openedAtMs <= previous.reopenedAtMs)
        previous.reopenedAtMs = Math.max(previous.reopenedAtMs, window.reopenedAtMs);
      else merged.push({ ...window });
    }
    windowsByScope.set(scope, merged);
  }

  const ids = new Set<string>();
  const attemptsByScope = new Map<string, RetryBreakerAttempt[]>();
  const missingTimingAttemptIds: string[] = [];
  for (const attempt of input.attempts) {
    if (
      !object(attempt) ||
      !identifier(attempt.id) ||
      ids.has(attempt.id) ||
      !identifier(attempt.scope) ||
      (attempt.offsetMs !== undefined && !offset(attempt.offsetMs)) ||
      !['initial', 'retry'].includes(attempt.kind as string) ||
      (attempt.classification !== undefined &&
        !['eligible', 'half-open', 'ineligible'].includes(attempt.classification as string))
    )
      return invalid();
    ids.add(attempt.id);
    if (attempt.offsetMs === undefined) missingTimingAttemptIds.push(attempt.id);
    const attempts = attemptsByScope.get(attempt.scope) ?? [];
    attempts.push({ ...(attempt as unknown as RetryBreakerAttempt) });
    attemptsByScope.set(attempt.scope, attempts);
  }

  const matches: RetryBreakerWindowFitMatch[] = [];
  for (const [scope, windows] of windowsByScope) {
    const attempts = (attemptsByScope.get(scope) ?? [])
      .filter((a) => a.offsetMs !== undefined)
      .sort((a, b) => a.offsetMs! - b.offsetMs! || a.id.localeCompare(b.id));
    for (const window of windows) {
      const retryIds = attempts
        .filter(
          (a) =>
            a.kind === 'retry' &&
            a.offsetMs! >= window.openedAtMs &&
            a.offsetMs! < window.reopenedAtMs,
        )
        .map((a) => a.id);
      if (retryIds.length === 0) continue;
      const later = attempts.find(
        (a) => a.offsetMs! >= window.reopenedAtMs && a.classification !== 'ineligible',
      );
      const match: RetryBreakerWindowFitMatch = {
        scope,
        window: { ...window },
        retryIds,
        ...(later && later.classification === 'half-open'
          ? { laterAttemptUncertain: { id: later.id, offsetMs: later.offsetMs! } }
          : later && later.classification !== 'eligible'
            ? { laterAttemptUncertain: { id: later.id, offsetMs: later.offsetMs! } }
            : later
              ? { firstLaterEligibleAttempt: { id: later.id, offsetMs: later.offsetMs! } }
              : {}),
      };
      matches.push(match);
    }
  }
  matches.sort(
    (a, b) => a.scope.localeCompare(b.scope) || a.window.openedAtMs - b.window.openedAtMs,
  );
  return {
    validatorVersion: RETRY_BREAKER_WINDOW_FIT_VERSION,
    evidenceLevel: 'static_tool',
    status: matches.length
      ? 'retries-in-open-window'
      : missingTimingAttemptIds.length
        ? 'unknown'
        : 'fit',
    matches,
    missingTimingAttemptIds: missingTimingAttemptIds.sort(),
  };
}
