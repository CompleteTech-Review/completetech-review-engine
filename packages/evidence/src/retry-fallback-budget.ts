/** Offline comparison of sequential primary and fallback retry budgets. */
import { assessRetryTimeEnvelopes, type RetryTimeSource } from './retry-time-envelope.js';

export const RETRY_FALLBACK_BUDGET_VERSION = '1.0.0';
const LIMIT = 1_000;

export interface RetryFallbackBudgetPolicy {
  readonly source?: RetryTimeSource;
  readonly operationId: string;
  readonly deadlineMs?: number;
  readonly primary: {
    readonly totalAttempts?: number;
    readonly perAttemptMs?: number;
    readonly retryDelayBoundsMs?: readonly { readonly max?: number }[];
  };
  readonly fallback: {
    readonly enabled: boolean;
    readonly path?: 'sequential' | 'parallel';
    readonly firstAttemptMinMs?: number;
    readonly handoffDelayMs?: number;
  };
}

export interface RetryFallbackBudgetCheck {
  readonly status:
    'fits' | 'possible-exhaustion' | 'primary-exceeds-deadline' | 'not-applicable' | 'unknown';
  readonly operationId: string;
  readonly source?: RetryTimeSource;
  readonly primaryWorstCaseMs?: number;
  readonly deadlineMs?: number;
  readonly remainingMs?: number;
  readonly handoffDelayMs?: number;
  readonly fallbackFirstAttemptMs?: number;
  readonly requiredFallbackMs?: number;
  readonly shortfallMs?: number;
  readonly observedIncident: false;
  readonly reason?: 'missing-evidence' | 'inconsistent-attempt-count' | 'unsafe-arithmetic';
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_FALLBACK_BUDGET_VERSION;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function duration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Compare normalized schedules; fallback is assessed only when explicitly sequential. */
export function assessRetryFallbackBudgets(policies: readonly RetryFallbackBudgetPolicy[]): {
  readonly version: typeof RETRY_FALLBACK_BUDGET_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly checks: readonly RetryFallbackBudgetCheck[];
} {
  if (!Array.isArray(policies) || policies.length > LIMIT)
    throw new Error('invalid normalized input');
  const checks: RetryFallbackBudgetCheck[] = [];
  for (const policy of policies) {
    if (
      !object(policy) ||
      typeof policy.operationId !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(policy.operationId) ||
      !object(policy.primary) ||
      !object(policy.fallback)
    )
      throw new Error('invalid normalized input');
    const normalized = policy as unknown as RetryFallbackBudgetPolicy;
    const { fallback } = normalized;
    if (
      typeof fallback.enabled !== 'boolean' ||
      (fallback.path !== undefined &&
        fallback.path !== 'sequential' &&
        fallback.path !== 'parallel')
    )
      throw new Error('invalid normalized input');
    for (const value of [
      normalized.deadlineMs,
      normalized.primary.perAttemptMs,
      normalized.fallback.firstAttemptMinMs,
      normalized.fallback.handoffDelayMs,
    ])
      if (value !== undefined && !duration(value)) throw new Error('invalid normalized input');
    const base = {
      operationId: normalized.operationId,
      ...(normalized.source ? { source: { ...normalized.source } } : {}),
      observedIncident: false as const,
      evidenceLevel: 'static_tool' as const,
      validatorVersion: RETRY_FALLBACK_BUDGET_VERSION as typeof RETRY_FALLBACK_BUDGET_VERSION,
    };
    if (!fallback.enabled || fallback.path === 'parallel') {
      checks.push({ ...base, status: 'not-applicable' });
      continue;
    }
    const envelopePolicy = {
      ...(normalized.source ? { source: normalized.source } : {}),
      ...(normalized.primary.totalAttempts !== undefined
        ? { totalAttempts: normalized.primary.totalAttempts }
        : {}),
      ...(normalized.primary.perAttemptMs !== undefined
        ? { perAttemptMs: normalized.primary.perAttemptMs }
        : {}),
      ...(normalized.primary.retryDelayBoundsMs !== undefined
        ? { retryDelayBoundsMs: normalized.primary.retryDelayBoundsMs }
        : {}),
      ...(normalized.deadlineMs !== undefined ? { deadlineMs: normalized.deadlineMs } : {}),
    };
    const envelope = assessRetryTimeEnvelopes([envelopePolicy]).checks[0]!;
    if (envelope.status === 'unknown') {
      checks.push({
        ...base,
        status: 'unknown',
        ...(envelope.reason ? { reason: envelope.reason } : {}),
      });
      continue;
    }
    if (envelope.status === 'exceeds') {
      checks.push({
        ...base,
        status: 'primary-exceeds-deadline',
        primaryWorstCaseMs: envelope.worstCaseMs!,
        deadlineMs: envelope.deadlineMs!,
      });
      continue;
    }
    if (
      fallback.path !== 'sequential' ||
      !duration(fallback.firstAttemptMinMs) ||
      !duration(fallback.handoffDelayMs)
    ) {
      checks.push({
        ...base,
        status: 'unknown',
        reason: 'missing-evidence',
        primaryWorstCaseMs: envelope.worstCaseMs!,
        deadlineMs: envelope.deadlineMs!,
      });
      continue;
    }
    const requiredFallbackMs = fallback.firstAttemptMinMs + fallback.handoffDelayMs;
    if (!Number.isSafeInteger(requiredFallbackMs)) {
      checks.push({ ...base, status: 'unknown', reason: 'unsafe-arithmetic' });
      continue;
    }
    const remainingMs = envelope.deadlineMs! - envelope.worstCaseMs!;
    const shortfallMs = Math.max(0, requiredFallbackMs - remainingMs);
    checks.push({
      ...base,
      status: shortfallMs > 0 ? 'possible-exhaustion' : 'fits',
      primaryWorstCaseMs: envelope.worstCaseMs!,
      deadlineMs: envelope.deadlineMs!,
      remainingMs,
      handoffDelayMs: fallback.handoffDelayMs,
      fallbackFirstAttemptMs: fallback.firstAttemptMinMs,
      requiredFallbackMs,
      shortfallMs,
    });
  }
  return { version: RETRY_FALLBACK_BUDGET_VERSION, evidenceLevel: 'static_tool', checks };
}
