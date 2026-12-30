import type { App } from '@ctr/github-app';

export interface ConfirmedDeliveryAttempt {
  attemptId: string;
  completedAt: number;
  outcome: 'failed' | 'succeeded';
}

export interface RedriveInput {
  app: App;
  deliveryId: number;
  attempts: readonly ConfirmedDeliveryAttempt[];
  unresolvedRequestIds: readonly string[];
  now: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export type RedriveDecision = {
  app: App;
  deliveryId: number;
  failureCount: number;
  alert: boolean;
} & ({ kind: 'succeeded' | 'unresolved' } | { kind: 'wait' | 'retry'; retryAt: number });

/** Pure decision over complete, authoritative evidence for one app and delivery. */
export function decideDeliveryRedrive(input: RedriveInput): RedriveDecision {
  const { app, deliveryId, attempts, unresolvedRequestIds, now, baseDelayMs, maxDelayMs } = input;
  const integer = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (
    (app !== 'review' && app !== 'planner') ||
    !integer(deliveryId) ||
    deliveryId === 0 ||
    !integer(now) ||
    !integer(baseDelayMs) ||
    baseDelayMs === 0 ||
    !integer(maxDelayMs) ||
    maxDelayMs < baseDelayMs ||
    !Array.isArray(attempts) ||
    attempts.length === 0 ||
    !Array.isArray(unresolvedRequestIds)
  )
    throw new Error('Invalid redrive input');

  const unique = new Map<string, ConfirmedDeliveryAttempt>();
  for (const attempt of attempts) {
    if (!attempt || typeof attempt !== 'object') {
      throw new Error('Invalid attempt evidence');
    }
    const { attemptId, completedAt, outcome } = attempt;
    if (
      typeof attemptId !== 'string' ||
      !attemptId.trim() ||
      attemptId !== attemptId.trim() ||
      !integer(completedAt) ||
      completedAt > now ||
      (outcome !== 'failed' && outcome !== 'succeeded')
    ) {
      throw new Error('Invalid attempt evidence');
    }
    const previous = unique.get(attemptId);
    if (previous && (previous.completedAt !== completedAt || previous.outcome !== outcome)) {
      throw new Error('Conflicting attempt evidence');
    }
    if (!previous) {
      unique.set(attemptId, { attemptId, completedAt, outcome });
    }
  }
  const unresolved: string[] = [];
  for (const id of unresolvedRequestIds) {
    if (typeof id !== 'string' || !id.trim() || id !== id.trim())
      throw new Error('Invalid request identity');
    unresolved.push(id);
  }
  const records = [...unique.values()];
  const failures = records.filter((attempt) => attempt.outcome === 'failed');
  const failureCount = failures.length;
  const common = { app, deliveryId, failureCount, alert: failureCount >= 3 };
  if (records.some((attempt) => attempt.outcome === 'succeeded'))
    return { ...common, kind: 'succeeded' };
  if (unresolved.some((id) => !unique.has(id))) return { ...common, kind: 'unresolved' };

  const lastFailure = failures.reduce(
    (latest, attempt) => Math.max(latest, attempt.completedAt),
    0,
  );
  // Saturate before multiplying, so large histories cannot overflow.
  let delay = baseDelayMs;
  for (let i = 1; i < failureCount && delay < maxDelayMs; i++) {
    delay = delay > Math.floor(maxDelayMs / 2) ? maxDelayMs : delay * 2;
  }
  const retryAt = lastFailure + delay;
  if (!Number.isSafeInteger(retryAt)) throw new Error('Retry time exceeds safe integer range');
  return { ...common, kind: now >= retryAt ? 'retry' : 'wait', retryAt };
}
