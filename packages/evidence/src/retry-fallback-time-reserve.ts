/** Offline comparison of retry schedules and a mandatory fallback reserve against a shared deadline. */
import {
  assessRetryTimeEnvelopes,
  type RetryTimeEnvelopePolicy,
  type RetryTimeSource,
} from './retry-time-envelope.js';

export const RETRY_FALLBACK_TIME_RESERVE_VERSION = '1.0.0';
const LIMIT = 1000;

export type RetryFallbackMode = 'mandatory' | 'skipped';

export interface RetryFallbackReserve {
  readonly source?: RetryTimeSource;
  /** Whether the fallback requires reserved time or is skipped by explicit terminal policy. */
  readonly mode?: RetryFallbackMode;
  /** Maximum time required for the fallback, in milliseconds. */
  readonly maxDurationMs?: number;
}

export interface RetryFallbackTimeReservePolicy extends RetryTimeEnvelopePolicy {
  readonly fallback?: RetryFallbackReserve;
}

export interface RetryFallbackReserveBreach {
  /** 1-indexed attempt number where cumulative primary time first exceeds the reserve-adjusted budget. */
  readonly attempt: number;
  /** True for retries (attempt >= 2); false when the initial attempt itself consumes the reserve. */
  readonly additionalAttempt: boolean;
  /** Delay immediately preceding this attempt, in milliseconds (0 for attempt 1). */
  readonly precedingDelayMs: number;
  /** Cumulative primary time through the end of this attempt, in milliseconds. */
  readonly cumulativeMs: number;
  /** Remaining primary budget after reserving fallback time (deadlineMs - fallbackReserveMs). */
  readonly primaryBudgetMs: number;
  /** Amount by which cumulative time through this attempt exceeds primaryBudgetMs. */
  readonly deficitMs: number;
}

export interface RetryFallbackTimeReserveCheck {
  readonly status: 'fits' | 'primary-exceeds' | 'reserve-exceeds' | 'unknown';
  readonly source?: RetryTimeSource;
  readonly fallbackSource?: RetryTimeSource;
  readonly fallbackMode?: RetryFallbackMode;
  readonly primaryWorstCaseMs?: number;
  readonly fallbackReserveMs?: number;
  readonly totalWorstCaseMs?: number;
  readonly deadlineMs?: number;
  readonly primaryExcessMs?: number;
  readonly excessMs?: number;
  readonly firstReserveBreach?: RetryFallbackReserveBreach;
  readonly reason?: 'missing-evidence' | 'inconsistent-attempt-count' | 'unsafe-arithmetic';
  /** Assigned only when the input satisfies the existing source provenance requirements. */
  readonly evidenceLevel?: 'static_tool';
  readonly validatorVersion: typeof RETRY_FALLBACK_TIME_RESERVE_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validSource(value: unknown): value is RetryTimeSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryTimeSource;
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

function duration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function findFirstReserveBreach(
  totalAttempts: number,
  perAttemptMs: number,
  delays: readonly { readonly max?: number }[],
  primaryBudgetMs: number,
): RetryFallbackReserveBreach | 'unsafe-arithmetic' | undefined {
  let cumulativeMs = 0;
  for (let index = 0; index < totalAttempts; index++) {
    const precedingDelayMs = index === 0 ? 0 : delays[index - 1]!.max!;
    const afterDelay = cumulativeMs + precedingDelayMs;
    if (!Number.isSafeInteger(afterDelay)) return 'unsafe-arithmetic';
    const afterAttempt = afterDelay + perAttemptMs;
    if (!Number.isSafeInteger(afterAttempt)) return 'unsafe-arithmetic';
    cumulativeMs = afterAttempt;
    if (cumulativeMs > primaryBudgetMs) {
      const deficitMs = cumulativeMs - primaryBudgetMs;
      if (!Number.isSafeInteger(deficitMs)) return 'unsafe-arithmetic';
      return {
        attempt: index + 1,
        additionalAttempt: index >= 1,
        precedingDelayMs,
        cumulativeMs,
        primaryBudgetMs,
        deficitMs,
      };
    }
  }
  return undefined;
}

/** The caller must bind normalized source identities and bounds to the reviewed snapshot. */
export function assessRetryFallbackTimeReserves(
  policies: readonly RetryFallbackTimeReservePolicy[],
): {
  readonly validatorVersion: typeof RETRY_FALLBACK_TIME_RESERVE_VERSION;
  readonly checks: readonly RetryFallbackTimeReserveCheck[];
} {
  if (!Array.isArray(policies) || policies.length > LIMIT)
    throw new Error('invalid normalized input');

  const checks: RetryFallbackTimeReserveCheck[] = [];
  for (const policy of policies) {
    if (!policy || typeof policy !== 'object' || Array.isArray(policy))
      throw new Error('invalid normalized input');
    if (policy.fallback !== undefined) {
      if (!policy.fallback || typeof policy.fallback !== 'object' || Array.isArray(policy.fallback))
        throw new Error('invalid normalized input');
      if (policy.fallback.source !== undefined && !validSource(policy.fallback.source))
        throw new Error('invalid normalized input');
      if (
        policy.fallback.mode !== undefined &&
        policy.fallback.mode !== 'mandatory' &&
        policy.fallback.mode !== 'skipped'
      )
        throw new Error('invalid normalized input');
    }

    // Reuse retry-time-envelope validation and worst-case calculation.
    const [primary] = assessRetryTimeEnvelopes([policy]).checks;
    const hasProvenance = policy.source !== undefined;
    const resultBase: {
      readonly source?: RetryTimeSource;
      readonly fallbackSource?: RetryTimeSource;
      readonly fallbackMode?: RetryFallbackMode;
      readonly evidenceLevel?: 'static_tool';
      readonly validatorVersion: typeof RETRY_FALLBACK_TIME_RESERVE_VERSION;
    } = {
      ...(hasProvenance ? { source: { ...policy.source! } } : {}),
      ...(policy.fallback?.source ? { fallbackSource: { ...policy.fallback.source } } : {}),
      ...(policy.fallback?.mode ? { fallbackMode: policy.fallback.mode } : {}),
      ...(hasProvenance ? { evidenceLevel: 'static_tool' as const } : {}),
      validatorVersion: RETRY_FALLBACK_TIME_RESERVE_VERSION,
    };

    const unknown = (reason: NonNullable<RetryFallbackTimeReserveCheck['reason']>) =>
      checks.push({ ...resultBase, status: 'unknown', reason });

    if (!primary || primary.status === 'unknown') {
      unknown(primary?.reason ?? 'missing-evidence');
      continue;
    }

    const fallback = policy.fallback;
    if (!fallback || !fallback.mode) {
      unknown('missing-evidence');
      continue;
    }

    if (fallback.mode === 'mandatory' && !duration(fallback.maxDurationMs)) {
      unknown('missing-evidence');
      continue;
    }

    const primaryWorstCaseMs = primary.worstCaseMs!;
    const deadlineMs = primary.deadlineMs!;
    const primaryExcessMs = primary.excessMs!;
    const fallbackReserveMs = fallback.mode === 'skipped' ? 0 : fallback.maxDurationMs!;
    const totalWorstCaseMs = primaryWorstCaseMs + fallbackReserveMs;

    if (!Number.isSafeInteger(totalWorstCaseMs)) {
      unknown('unsafe-arithmetic');
      continue;
    }

    const excessMs = totalWorstCaseMs > deadlineMs ? totalWorstCaseMs - deadlineMs : 0;

    if (primary.status === 'exceeds') {
      checks.push({
        ...resultBase,
        status: 'primary-exceeds',
        primaryWorstCaseMs,
        fallbackReserveMs,
        totalWorstCaseMs,
        deadlineMs,
        primaryExcessMs,
        excessMs,
      });
      continue;
    }

    if (totalWorstCaseMs <= deadlineMs) {
      checks.push({
        ...resultBase,
        status: 'fits',
        primaryWorstCaseMs,
        fallbackReserveMs,
        totalWorstCaseMs,
        deadlineMs,
        primaryExcessMs: 0,
        excessMs: 0,
      });
      continue;
    }

    const primaryBudgetMs = deadlineMs - fallbackReserveMs;
    const firstReserveBreach = findFirstReserveBreach(
      policy.totalAttempts!,
      policy.perAttemptMs!,
      policy.retryDelayBoundsMs!,
      primaryBudgetMs,
    );
    if (firstReserveBreach === 'unsafe-arithmetic') {
      unknown('unsafe-arithmetic');
      continue;
    }

    checks.push({
      ...resultBase,
      status: 'reserve-exceeds',
      primaryWorstCaseMs,
      fallbackReserveMs,
      totalWorstCaseMs,
      deadlineMs,
      primaryExcessMs: 0,
      excessMs,
      ...(firstReserveBreach ? { firstReserveBreach } : {}),
    });
  }

  return { validatorVersion: RETRY_FALLBACK_TIME_RESERVE_VERSION, checks };
}
