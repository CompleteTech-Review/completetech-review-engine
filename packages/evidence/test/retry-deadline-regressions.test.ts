import { describe, expect, it } from 'vitest';
import {
  RETRY_DEADLINE_REGRESSIONS_VERSION,
  compareRetryDeadlineRegressions,
  type RetryPolicySnapshot,
} from '../src/retry-deadline-regressions.js';

const policy = (revision: string, values: Record<string, unknown> = {}) => ({
  operationId: 'charge',
  source: { repository: 'acme.payments', revision, path: 'src/charge.ts', line: 8 },
  totalAttempts: 3,
  perAttemptMs: 20,
  retryDelayBoundsMs: [{ max: 5 }, { max: 5 }],
  deadlineMs: 70,
  ...values,
});
const snapshots = (
  beforeValues: Record<string, unknown> = {},
  afterValues: Record<string, unknown> = {},
): { before: RetryPolicySnapshot; after: RetryPolicySnapshot } => ({
  before: {
    repository: 'acme.payments',
    revision: 'base1',
    complete: true,
    policies: [policy('base1', beforeValues)],
  },
  after: {
    repository: 'acme.payments',
    revision: 'head1',
    complete: true,
    policies: [policy('head1', afterValues)],
  },
});

describe('retry deadline regressions', () => {
  it('reports a shorter deadline regression with both totals, deadlines and locations', () => {
    const result = compareRetryDeadlineRegressions({
      ...snapshots({}, { deadlineMs: 59 }),
      matchedOperationIds: ['charge'],
    });
    expect(result).toMatchObject({
      version: RETRY_DEADLINE_REGRESSIONS_VERSION,
      status: 'complete',
      evidenceLevel: 'static_tool',
      regressions: [
        {
          operationId: 'charge',
          before: { status: 'fits', worstCaseMs: 70, deadlineMs: 70 },
          after: {
            status: 'exceeds',
            worstCaseMs: 70,
            deadlineMs: 59,
            source: { revision: 'head1', path: 'src/charge.ts' },
          },
        },
      ],
      existingOverruns: [],
      unassessable: [],
    });
  });

  it('detects a longer per-attempt timeout and treats exact equality as fitting', () => {
    expect(
      compareRetryDeadlineRegressions({
        ...snapshots({}, { perAttemptMs: 21 }),
        matchedOperationIds: ['charge'],
      }).regressions[0]?.after,
    ).toMatchObject({ status: 'exceeds', worstCaseMs: 73, deadlineMs: 70 });
    expect(
      compareRetryDeadlineRegressions({
        ...snapshots({ deadlineMs: 70 }, { deadlineMs: 70 }),
        matchedOperationIds: ['charge'],
      }).regressions,
    ).toEqual([]);
  });

  it('keeps previously excessive schedules separate from new regressions', () => {
    const result = compareRetryDeadlineRegressions({
      ...snapshots({ deadlineMs: 69 }, { deadlineMs: 60 }),
      matchedOperationIds: ['charge'],
    });
    expect(result.regressions).toEqual([]);
    expect(result.existingOverruns).toHaveLength(1);
  });

  it('reports overflow, missing delay bounds and incompatible source bindings as unassessable', () => {
    const result = compareRetryDeadlineRegressions({
      before: {
        ...snapshots().before,
        policies: [policy('base1', { perAttemptMs: Number.MAX_SAFE_INTEGER })],
      },
      after: {
        ...snapshots().after,
        policies: [policy('head1', { retryDelayBoundsMs: undefined })],
      },
      matchedOperationIds: ['charge'],
    });
    expect(result.unassessable).toHaveLength(1);
    expect(result.unassessable[0]?.before?.reason).toBe('unsafe-arithmetic');
    expect(result.unassessable[0]?.after?.reason).toBe('missing-evidence');
    expect(
      compareRetryDeadlineRegressions({
        ...snapshots(
          {},
          {
            source: {
              repository: 'acme.payments',
              revision: 'head1',
              path: 'src/other.ts',
              line: 2,
            },
          },
        ),
        matchedOperationIds: ['charge'],
      }).unassessable[0]?.reason,
    ).toBe('incompatible-source');
  });

  it('rejects duplicate identities and does not report from incomplete snapshots', () => {
    const sample = snapshots();
    expect(() =>
      compareRetryDeadlineRegressions({
        before: { ...sample.before, policies: [policy('base1'), policy('base1')] },
        after: sample.after,
        matchedOperationIds: ['charge'],
      }),
    ).toThrow('invalid normalized input');
    expect(
      compareRetryDeadlineRegressions({
        before: { ...sample.before, complete: false },
        after: sample.after,
        matchedOperationIds: ['charge'],
      }),
    ).toMatchObject({
      status: 'inconclusive',
      regressions: [],
      unassessable: [{ reason: 'incomplete-snapshot' }],
    });
  });
});
