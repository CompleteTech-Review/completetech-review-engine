import type { App } from '@ctr/github-app';
import type { ConfirmedDeliveryAttempt } from './delivery-redrive-policy.js';
import type { DeliveryHistory } from './delivery-sweep.js';

export interface DeliveryAttemptConfirmation {
  app: App;
  deliveryId: number;
  requestId: string;
  attempt: ConfirmedDeliveryAttempt;
}

export interface ResolveDeliveryAttemptInput {
  /** Scope of the delivery lock currently held by the caller. */
  app: App;
  deliveryId: number;
  /** Current authoritative history read under that delivery lock. */
  history: DeliveryHistory;
  /** Trusted association between app, delivery, request and completed attempt. */
  confirmation: DeliveryAttemptConfirmation;
  /** Current clock time in nonnegative integer milliseconds; completion cannot be in the future. */
  now: number;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isApp(value: unknown): value is App {
  return value === 'review' || value === 'planner';
}

function isValidAttemptId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim() === value;
}

function isValidRequestId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.trim() === value && !/\s/u.test(value)
  );
}

function assertValidAttempt(
  attempt: unknown,
  now: number,
): asserts attempt is ConfirmedDeliveryAttempt {
  if (!attempt || typeof attempt !== 'object') {
    throw new Error('Invalid attempt evidence');
  }
  const candidate = attempt as Partial<ConfirmedDeliveryAttempt>;
  if (
    !isValidAttemptId(candidate.attemptId) ||
    !isNonNegativeSafeInteger(candidate.completedAt) ||
    candidate.completedAt > now ||
    (candidate.outcome !== 'failed' && candidate.outcome !== 'succeeded')
  ) {
    throw new Error('Invalid attempt evidence');
  }
}

function sameAttempt(a: ConfirmedDeliveryAttempt, b: ConfirmedDeliveryAttempt): boolean {
  return a.attemptId === b.attemptId && a.completedAt === b.completedAt && a.outcome === b.outcome;
}

/**
 * Pure transition from a claimed pending request to confirmed attempt history.
 *
 * The caller must hold the atomic lock for `(app, deliveryId)`, read the current
 * `DeliveryHistory` under that lock, establish a trusted association between the
 * app, delivery, request, and completed attempt, and persist the returned history
 * before releasing the lock. A submission acknowledgment alone cannot establish
 * an outcome.
 */
export function resolveDeliveryAttempt(input: ResolveDeliveryAttemptInput): DeliveryHistory {
  const { app, deliveryId, history, confirmation, now } = input;

  if (
    !isApp(app) ||
    !isNonNegativeSafeInteger(deliveryId) ||
    deliveryId === 0 ||
    !isNonNegativeSafeInteger(now) ||
    !history ||
    !Array.isArray(history.attempts) ||
    !Array.isArray(history.unresolvedRequestIds) ||
    !confirmation ||
    typeof confirmation !== 'object'
  ) {
    throw new Error('Invalid delivery resolution input');
  }

  if (
    !isApp(confirmation.app) ||
    confirmation.app !== app ||
    !isNonNegativeSafeInteger(confirmation.deliveryId) ||
    confirmation.deliveryId === 0 ||
    confirmation.deliveryId !== deliveryId
  ) {
    throw new Error('Confirmation scope does not match locked delivery');
  }

  if (!isValidRequestId(confirmation.requestId)) {
    throw new Error('Invalid request identity');
  }

  assertValidAttempt(confirmation.attempt, now);

  const existingAttempts = new Map<string, ConfirmedDeliveryAttempt>();
  for (const attempt of history.attempts) {
    assertValidAttempt(attempt, now);
    const previous = existingAttempts.get(attempt.attemptId);
    if (previous && !sameAttempt(previous, attempt)) {
      throw new Error('Conflicting attempt evidence');
    }
    existingAttempts.set(attempt.attemptId, attempt);
  }

  for (const id of history.unresolvedRequestIds) {
    if (!isValidAttemptId(id)) {
      throw new Error('Invalid request identity');
    }
  }

  const clonedAttempts = history.attempts.map((attempt) => ({ ...attempt }));
  const confirmed: ConfirmedDeliveryAttempt = {
    attemptId: confirmation.attempt.attemptId,
    completedAt: confirmation.attempt.completedAt,
    outcome: confirmation.attempt.outcome,
  };
  const isPending = history.unresolvedRequestIds.includes(confirmation.requestId);
  const recorded = existingAttempts.get(confirmed.attemptId);

  if (isPending) {
    if (recorded) {
      if (!sameAttempt(recorded, confirmed)) {
        throw new Error('Conflicting attempt evidence');
      }
      if (confirmed.attemptId !== confirmation.requestId) {
        throw new Error('Attempt identity is already recorded for another request');
      }
      return {
        attempts: clonedAttempts,
        unresolvedRequestIds: history.unresolvedRequestIds.filter(
          (id) => id !== confirmation.requestId,
        ),
      };
    }

    if (
      confirmed.attemptId !== confirmation.requestId &&
      history.unresolvedRequestIds.includes(confirmed.attemptId)
    ) {
      throw new Error('Attempt identity matches another unresolved request');
    }

    return {
      attempts: [...clonedAttempts, confirmed],
      unresolvedRequestIds: history.unresolvedRequestIds.filter(
        (id) => id !== confirmation.requestId,
      ),
    };
  }

  if (recorded) {
    if (!sameAttempt(recorded, confirmed)) {
      throw new Error('Conflicting attempt evidence');
    }
    return {
      attempts: clonedAttempts,
      unresolvedRequestIds: [...history.unresolvedRequestIds],
    };
  }

  throw new Error('Confirmation does not match an unresolved request');
}
