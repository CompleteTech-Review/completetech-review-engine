/** Compare caller-normalized retry schedules across two repository snapshots. */
import {
  assessRetryTimeEnvelopes,
  type RetryTimeEnvelopeCheck,
  type RetryTimeEnvelopePolicy,
} from './retry-time-envelope.js';

export const RETRY_BUDGET_CROSSINGS_VERSION = '1.0.0';
const LIMIT = 1_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface IdentifiedRetryBudgetPolicy extends RetryTimeEnvelopePolicy {
  readonly policyId: string;
}

export interface RetryBudgetPolicySnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: boolean;
  readonly policies: readonly IdentifiedRetryBudgetPolicy[];
}

export interface RetryBudgetCrossing {
  readonly policyId: string;
  readonly before: RetryTimeEnvelopeCheck;
  readonly after: RetryTimeEnvelopeCheck;
}

export interface RetryBudgetAssessment {
  readonly policyId: string;
  readonly before: RetryTimeEnvelopeCheck | null;
  readonly after: RetryTimeEnvelopeCheck | null;
  readonly reason?: 'unmatched-policy' | 'incomplete-snapshot';
}

export interface RetryBudgetCrossingResult {
  readonly version: typeof RETRY_BUDGET_CROSSINGS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'static_tool';
  readonly crossings: readonly RetryBudgetCrossing[];
  readonly existingOverruns: readonly RetryBudgetAssessment[];
  readonly unassessable: readonly RetryBudgetAssessment[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Reports transitions from fitting to exceeding using the shared exact envelope
 * calculation. IDs are matched within the single repository named by both snapshots.
 */
export function assessRetryTimeEnvelopeCrossings(input: {
  readonly before: RetryBudgetPolicySnapshot;
  readonly after: RetryBudgetPolicySnapshot;
}): RetryBudgetCrossingResult {
  if (!object(input)) return invalid();
  const normalize = (value: unknown): Map<string, IdentifiedRetryBudgetPolicy> => {
    if (
      !object(value) ||
      typeof value.repository !== 'string' ||
      !ID.test(value.repository) ||
      typeof value.revision !== 'string' ||
      !ID.test(value.revision) ||
      typeof value.complete !== 'boolean' ||
      !Array.isArray(value.policies) ||
      value.policies.length > LIMIT
    )
      return invalid();
    const policies = new Map<string, IdentifiedRetryBudgetPolicy>();
    for (const candidate of value.policies) {
      if (
        !object(candidate) ||
        typeof candidate.policyId !== 'string' ||
        !ID.test(candidate.policyId) ||
        policies.has(candidate.policyId)
      )
        return invalid();
      if (
        candidate.source !== undefined &&
        (!object(candidate.source) ||
          candidate.source.repository !== value.repository ||
          candidate.source.revision !== value.revision)
      )
        return invalid();
      policies.set(candidate.policyId, candidate as unknown as IdentifiedRetryBudgetPolicy);
    }
    return policies;
  };
  const beforePolicies = normalize(input.before);
  const afterPolicies = normalize(input.after);
  if (
    input.before.repository !== input.after.repository ||
    input.before.revision === input.after.revision
  )
    return invalid();

  const checks = (policies: Map<string, IdentifiedRetryBudgetPolicy>) =>
    new Map(
      [...policies].map(([id, policy]) => [id, assessRetryTimeEnvelopes([policy]).checks[0]!]),
    );
  const beforeChecks = checks(beforePolicies);
  const afterChecks = checks(afterPolicies);
  const crossings: RetryBudgetCrossing[] = [];
  const existingOverruns: RetryBudgetAssessment[] = [];
  const unassessable: RetryBudgetAssessment[] = [];
  const ids = [...new Set([...beforePolicies.keys(), ...afterPolicies.keys()])].sort();
  for (const policyId of ids) {
    const before = beforeChecks.get(policyId) ?? null;
    const after = afterChecks.get(policyId) ?? null;
    if (!input.before.complete || !input.after.complete) {
      unassessable.push({ policyId, before, after, reason: 'incomplete-snapshot' });
    } else if (!before || !after) {
      unassessable.push({ policyId, before, after, reason: 'unmatched-policy' });
    } else if (before.status === 'exceeds') {
      existingOverruns.push({ policyId, before, after });
    } else if (before.status === 'unknown' || after.status === 'unknown') {
      unassessable.push({ policyId, before, after });
    } else if (before.status === 'fits' && after.status === 'exceeds') {
      crossings.push({ policyId, before, after });
    }
  }
  return {
    version: RETRY_BUDGET_CROSSINGS_VERSION,
    status: input.before.complete && input.after.complete ? 'complete' : 'inconclusive',
    evidenceLevel: 'static_tool',
    crossings,
    existingOverruns,
    unassessable,
  };
}
