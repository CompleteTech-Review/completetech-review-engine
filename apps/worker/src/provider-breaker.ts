import {
  decideStageRetry,
  type StageRetryDecision,
  type StageRetryInput,
} from './stage-retry-policy.js';

/** One caller-confirmed provider failure in the supplied ordered window. */
export interface ConfirmedProviderFailure {
  attemptId: string;
  tenantId: string;
  providerRevision: string;
  sequence: number;
}

export interface ProviderBreakerInput {
  tenantId: string;
  providerRevision: string;
  threshold: number;
  failures: ConfirmedProviderFailure[];
}

export interface ProviderBreakerRetryInput {
  retry: StageRetryInput;
  breaker: ProviderBreakerInput;
}

export type ProviderBreakerRetryDecision = StageRetryDecision | { kind: 'breaker_open' };

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Applies an explicit provider failure threshold to an otherwise eligible retry.
 * The caller supplies the ordered window and determines which failures qualify.
 */
export function decideProviderBreakerRetry(
  input: ProviderBreakerRetryInput,
): ProviderBreakerRetryDecision {
  const retry = input.retry;
  const breaker = input.breaker;
  if (!breaker) {
    throw new Error('Invalid provider breaker input');
  }
  const tenantId = breaker.tenantId;
  const providerRevision = breaker.providerRevision;
  const threshold = breaker.threshold;
  const failures = breaker.failures;
  if (
    !validText(tenantId) ||
    !validText(providerRevision) ||
    !Number.isSafeInteger(threshold) ||
    threshold < 1 ||
    !Array.isArray(failures)
  ) {
    throw new Error('Invalid provider breaker input');
  }

  const attempts = new Map<string, number>();
  let previousSequence = 0;
  for (const failure of failures) {
    if (!failure) {
      throw new Error('Invalid provider failure evidence');
    }
    const attemptId = failure.attemptId;
    const failureTenantId = failure.tenantId;
    const failureProviderRevision = failure.providerRevision;
    const sequence = failure.sequence;
    if (
      !validText(attemptId) ||
      failureTenantId !== tenantId ||
      failureProviderRevision !== providerRevision ||
      !Number.isSafeInteger(sequence) ||
      sequence < 1
    ) {
      throw new Error('Invalid provider failure evidence');
    }

    const previousSequenceForAttempt = attempts.get(attemptId);
    if (previousSequenceForAttempt !== undefined) {
      if (previousSequenceForAttempt !== sequence) {
        throw new Error('Conflicting provider failure evidence');
      }
      continue;
    }
    if (sequence <= previousSequence) {
      throw new Error('Provider failure window is not ordered');
    }
    previousSequence = sequence;
    attempts.set(attemptId, sequence);
  }

  const decision = decideStageRetry(retry);
  if (decision.kind === 'retry' && attempts.size >= threshold) {
    return { kind: 'breaker_open' };
  }
  return decision;
}
