import {
  assessRetryAfterBudgets,
  type RetryAfterBudgetCheck,
  type RetryAfterBudgetInput,
} from './retry-after-budget.js';
import { assessRetryTimeEnvelopes } from './retry-time-envelope.js';

/** Static composition of a retry-after wait and the remaining retry schedule. */
export const RETRY_AFTER_TAIL_FEASIBILITY_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryAfterTailFeasibilityInput {
  readonly budget: RetryAfterBudgetInput;
  /** Caller supplied maxima after the next attempt; exactly one per later retry. */
  readonly retryDelayBoundsMs?: readonly { readonly max?: number }[];
}

export interface RetryAfterTailFeasibilityCheck {
  readonly status: 'fits' | 'exhausted' | 'next-attempt-exceeds' | 'later-shortfall' | 'unknown';
  readonly source?: RetryAfterBudgetCheck['source'];
  readonly budgetCheck?: RetryAfterBudgetCheck;
  readonly firstCrossingAttempt?: number;
  readonly crossingPrefixMs?: number;
  readonly deadlineMs?: number;
  readonly excessMs?: number;
  readonly reason?: 'missing-evidence' | 'inconsistent-attempt-count' | 'unsafe-arithmetic';
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_AFTER_TAIL_FEASIBILITY_VERSION;
}

/** Caller-normalized static analysis only; this function never executes a request or changes policy. */
export function assessRetryAfterTailFeasibility(
  inputs: readonly RetryAfterTailFeasibilityInput[],
): {
  readonly validatorVersion: typeof RETRY_AFTER_TAIL_FEASIBILITY_VERSION;
  readonly checks: readonly RetryAfterTailFeasibilityCheck[];
} {
  if (!Array.isArray(inputs) || inputs.length > LIMIT) throw new Error('invalid normalized input');
  const checks: RetryAfterTailFeasibilityCheck[] = [];

  for (const item of inputs) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !item.budget ||
      typeof item.budget !== 'object'
    )
      throw new Error('invalid normalized input');
    const bounds: RetryAfterTailFeasibilityInput['retryDelayBoundsMs'] = item.retryDelayBoundsMs;
    if (
      bounds !== undefined &&
      (!Array.isArray(bounds) ||
        bounds.length > LIMIT ||
        bounds.some((b) => !b || typeof b !== 'object' || Array.isArray(b)))
    )
      throw new Error('invalid normalized input');

    const budget = assessRetryAfterBudgets([item.budget]).checks[0]!;
    const base = {
      ...(budget.source ? { source: budget.source } : {}),
      budgetCheck: budget,
      evidenceLevel: 'static_tool' as const,
      validatorVersion:
        RETRY_AFTER_TAIL_FEASIBILITY_VERSION as typeof RETRY_AFTER_TAIL_FEASIBILITY_VERSION,
    };
    const unknown = (reason: NonNullable<RetryAfterTailFeasibilityCheck['reason']>) =>
      checks.push({ ...base, status: 'unknown', reason });

    if (budget.status === 'unknown') {
      unknown(budget.reason === 'unsafe-arithmetic' ? 'unsafe-arithmetic' : 'missing-evidence');
      continue;
    }
    if (budget.status === 'exhausted') {
      checks.push({ ...base, status: 'exhausted' });
      continue;
    }
    if (budget.status === 'exceeds') {
      checks.push({
        ...base,
        status: 'next-attempt-exceeds',
        firstCrossingAttempt: budget.attemptsUsed! + 1,
        crossingPrefixMs: budget.projectedCompletionMs!,
        deadlineMs: budget.deadlineMs!,
        excessMs: budget.excessMs!,
      });
      continue;
    }

    if (!bounds) {
      unknown('missing-evidence');
      continue;
    }
    if (bounds.length !== budget.remainingAttempts! - 1) {
      unknown('inconsistent-attempt-count');
      continue;
    }
    if (bounds.some((bound) => !Number.isSafeInteger(bound.max) || (bound.max as number) < 0)) {
      unknown('missing-evidence');
      continue;
    }

    const remainingAttempts = budget.remainingAttempts!;
    const tailBounds = bounds;
    const perAttemptMs = item.budget.perAttemptMs!;
    let elapsedFromNextStart = perAttemptMs;
    let crossing: { attempt: number; duration: number } | undefined;
    let unsafe = false;
    for (let tailIndex = 0; tailIndex < remainingAttempts - 1; tailIndex++) {
      const delay = tailBounds[tailIndex]!.max!;
      const withDelay = elapsedFromNextStart + delay;
      if (!Number.isSafeInteger(withDelay)) {
        unsafe = true;
        break;
      }
      const nextAttemptDuration = withDelay + perAttemptMs;
      if (!Number.isSafeInteger(nextAttemptDuration)) {
        unsafe = true;
        break;
      }
      const prefix = budget.nextAttemptStartMs! + nextAttemptDuration;
      if (!Number.isSafeInteger(prefix)) {
        unsafe = true;
        break;
      }
      const envelope = assessRetryTimeEnvelopes([
        {
          source: budget.source!,
          totalAttempts: tailIndex + 2,
          perAttemptMs,
          retryDelayBoundsMs: tailBounds.slice(0, tailIndex + 1),
          deadlineMs: budget.deadlineMs! - budget.nextAttemptStartMs!,
        },
      ]).checks[0]!;
      if (envelope.status === 'unknown') {
        unsafe = envelope.reason === 'unsafe-arithmetic';
        if (!unsafe) {
          unknown(
            envelope.reason === 'inconsistent-attempt-count'
              ? 'inconsistent-attempt-count'
              : 'missing-evidence',
          );
        }
        break;
      }
      if (envelope.status === 'exceeds') {
        crossing = { attempt: budget.attemptsUsed! + tailIndex + 2, duration: prefix };
        break;
      }
      elapsedFromNextStart = nextAttemptDuration;
    }
    if (unsafe) {
      unknown('unsafe-arithmetic');
      continue;
    }
    if (crossing) {
      checks.push({
        ...base,
        status: 'later-shortfall',
        firstCrossingAttempt: crossing.attempt,
        crossingPrefixMs: crossing.duration,
        deadlineMs: budget.deadlineMs!,
        excessMs: crossing.duration - budget.deadlineMs!,
      });
      continue;
    }
    checks.push({ ...base, status: 'fits', deadlineMs: budget.deadlineMs!, excessMs: 0 });
  }
  return { validatorVersion: RETRY_AFTER_TAIL_FEASIBILITY_VERSION, checks };
}
