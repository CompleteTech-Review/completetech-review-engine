/** Pure comparison of caller-normalized retry envelopes across two repository revisions. */
import {
  assessRetryTimeEnvelopes,
  type RetryTimeEnvelopeCheck,
  type RetryTimeEnvelopePolicy,
  type RetryTimeSource,
} from './retry-time-envelope.js';

export const RETRY_DEADLINE_REGRESSIONS_VERSION = '1.0.0';

export interface IdentifiedRetryPolicy extends RetryTimeEnvelopePolicy {
  readonly operationId: string;
}

export interface RetryPolicySnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: boolean;
  readonly policies: readonly IdentifiedRetryPolicy[];
}

export interface RetryDeadlineRegressionInput {
  readonly before: RetryPolicySnapshot;
  readonly after: RetryPolicySnapshot;
  /** Operation IDs the caller explicitly matched between the two snapshots. */
  readonly matchedOperationIds: readonly string[];
}

export interface RetryDeadlineRegression {
  readonly operationId: string;
  readonly before: RetryTimeEnvelopeCheck;
  readonly after: RetryTimeEnvelopeCheck;
}

export interface RetryDeadlineAssessment {
  readonly operationId: string;
  readonly before: RetryTimeEnvelopeCheck | null;
  readonly after: RetryTimeEnvelopeCheck | null;
  readonly reason?: 'unmatched-operation' | 'incompatible-source' | 'incomplete-snapshot';
}

export interface RetryDeadlineRegressionResult {
  readonly version: typeof RETRY_DEADLINE_REGRESSIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'static_tool';
  readonly regressions: readonly RetryDeadlineRegression[];
  readonly existingOverruns: readonly RetryDeadlineAssessment[];
  readonly unassessable: readonly RetryDeadlineAssessment[];
}

const LIMIT = 1_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

function invalid(): never {
  throw new Error('invalid normalized input');
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameBinding(
  before: RetryTimeSource | undefined,
  after: RetryTimeSource | undefined,
): boolean {
  return (
    !!before && !!after && before.repository === after.repository && before.path === after.path
  );
}

function sorted<T extends { operationId: string }>(items: T[]): T[] {
  return items.sort((a, b) =>
    a.operationId < b.operationId ? -1 : a.operationId > b.operationId ? 1 : 0,
  );
}

/**
 * Reports schedules that cross from fitting to exceeding across explicitly matched
 * operations. Envelope arithmetic and unknown handling remain owned by
 * assessRetryTimeEnvelopes.
 */
export function compareRetryDeadlineRegressions(
  input: RetryDeadlineRegressionInput,
): RetryDeadlineRegressionResult {
  if (!object(input) || !Array.isArray(input.matchedOperationIds)) return invalid();
  const normalize = (snapshot: unknown): Map<string, IdentifiedRetryPolicy> => {
    if (
      !object(snapshot) ||
      typeof snapshot.repository !== 'string' ||
      !ID.test(snapshot.repository) ||
      typeof snapshot.revision !== 'string' ||
      !ID.test(snapshot.revision) ||
      typeof snapshot.complete !== 'boolean' ||
      !Array.isArray(snapshot.policies) ||
      snapshot.policies.length > LIMIT
    )
      return invalid();
    const policies = new Map<string, IdentifiedRetryPolicy>();
    for (const candidate of snapshot.policies) {
      if (
        !object(candidate) ||
        typeof candidate.operationId !== 'string' ||
        !ID.test(candidate.operationId) ||
        policies.has(candidate.operationId)
      )
        return invalid();
      const source = candidate.source;
      if (
        source !== undefined &&
        (!object(source) ||
          source.repository !== snapshot.repository ||
          source.revision !== snapshot.revision)
      )
        return invalid();
      policies.set(candidate.operationId, candidate as unknown as IdentifiedRetryPolicy);
    }
    return policies;
  };
  const beforePolicies = normalize(input.before);
  const afterPolicies = normalize(input.after);
  if (
    input.before.repository !== input.after.repository ||
    input.before.revision === input.after.revision ||
    input.matchedOperationIds.length > LIMIT
  )
    return invalid();
  const matched = new Set<string>();
  for (const id of input.matchedOperationIds) {
    if (typeof id !== 'string' || !ID.test(id) || matched.has(id)) return invalid();
    matched.add(id);
  }

  const beforeChecks = new Map<string, RetryTimeEnvelopeCheck>();
  const afterChecks = new Map<string, RetryTimeEnvelopeCheck>();
  for (const [id, policy] of beforePolicies)
    beforeChecks.set(id, assessRetryTimeEnvelopes([policy]).checks[0]!);
  for (const [id, policy] of afterPolicies)
    afterChecks.set(id, assessRetryTimeEnvelopes([policy]).checks[0]!);

  const regressions: RetryDeadlineRegression[] = [];
  const existingOverruns: RetryDeadlineAssessment[] = [];
  const unassessable: RetryDeadlineAssessment[] = [];
  for (const operationId of [...matched].sort()) {
    const before = beforeChecks.get(operationId) ?? null;
    const after = afterChecks.get(operationId) ?? null;
    if (!input.before.complete || !input.after.complete) {
      unassessable.push({ operationId, before, after, reason: 'incomplete-snapshot' });
      continue;
    }
    if (!before || !after) {
      unassessable.push({ operationId, before, after, reason: 'unmatched-operation' });
      continue;
    }
    if (!sameBinding(before.source, after.source)) {
      unassessable.push({ operationId, before, after, reason: 'incompatible-source' });
      continue;
    }
    if (before.status === 'unknown' || after.status === 'unknown') {
      unassessable.push({ operationId, before, after });
    } else if (before.status === 'fits' && after.status === 'exceeds') {
      regressions.push({ operationId, before, after });
    } else if (before.status === 'exceeds') {
      existingOverruns.push({ operationId, before, after });
    }
  }
  return {
    version: RETRY_DEADLINE_REGRESSIONS_VERSION,
    status: input.before.complete && input.after.complete ? 'complete' : 'inconclusive',
    evidenceLevel: 'static_tool',
    regressions: sorted(regressions),
    existingOverruns: sorted(existingOverruns),
    unassessable: sorted(unassessable),
  };
}
