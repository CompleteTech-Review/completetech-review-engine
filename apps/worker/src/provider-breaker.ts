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
  const { breaker } = input;
  if (
    !breaker ||
    !validText(breaker.tenantId) ||
    !validText(breaker.providerRevision) ||
    !Number.isSafeInteger(breaker.threshold) ||
    breaker.threshold < 1 ||
    !Array.isArray(breaker.failures)
  ) {
    throw new Error('Invalid provider breaker input');
  }

  const attempts = new Map<string, ConfirmedProviderFailure>();
  let previousSequence = 0;
  for (const failure of breaker.failures) {
    if (
      !failure ||
      !validText(failure.attemptId) ||
      failure.tenantId !== breaker.tenantId ||
      failure.providerRevision !== breaker.providerRevision ||
      !Number.isSafeInteger(failure.sequence) ||
      failure.sequence < 1
    ) {
      throw new Error('Invalid provider failure evidence');
    }

    const previous = attempts.get(failure.attemptId);
    if (previous) {
      if (
        previous.tenantId !== failure.tenantId ||
        previous.providerRevision !== failure.providerRevision ||
        previous.sequence !== failure.sequence
      ) {
        throw new Error('Conflicting provider failure evidence');
      }
      continue;
    }
    if (failure.sequence <= previousSequence) {
      throw new Error('Provider failure window is not ordered');
    }
    previousSequence = failure.sequence;
    attempts.set(failure.attemptId, failure);
  }

  const decision = decideStageRetry(input.retry);
  if (decision.kind === 'retry' && attempts.size >= breaker.threshold) {
    return { kind: 'breaker_open' };
  }
  return decision;
}
