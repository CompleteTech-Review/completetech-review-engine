import { describe, expect, it } from 'vitest';
import {
  RETRY_DELAY_CEILING_GROWTH_VERSION,
  compareRetryDelayCeilingGrowth,
} from '../src/retry-delay-ceiling-growth.js';

const policy = (revision: string, bounds: number[], values: Record<string, unknown> = {}) => ({
  policyId: 'charge',
  source: { repository: 'acme.payments', revision, path: 'src/charge.ts', line: 8 },
  totalAttempts: bounds.length + 1,
  retryDelayBoundsMs: bounds.map((max) => ({ max })),
  ...values,
});
const snapshots = (beforeBounds = [5, 8], afterBounds = [5, 13]) => ({
  before: {
    repository: 'acme.payments',
    revision: 'base1',
    complete: true,
    policies: [policy('base1', beforeBounds)],
  },
  after: {
    repository: 'acme.payments',
    revision: 'head1',
    complete: true,
    policies: [policy('head1', afterBounds)],
  },
});

describe('retry delay ceiling growth', () => {
  it('reports an increased longest retry delay with its trusted policy identity and durations', () => {
    expect(
      compareRetryDelayCeilingGrowth({ ...snapshots(), matchedPolicyIds: ['charge'] }),
    ).toMatchObject({
      version: RETRY_DELAY_CEILING_GROWTH_VERSION,
      status: 'complete',
      evidenceLevel: 'static_tool',
      growth: [{ policyId: 'charge', beforeMs: 8, afterMs: 13 }],
      unassessable: [],
    });
  });

  it('handles single attempts and fixed delays without inventing growth', () => {
    expect(
      compareRetryDelayCeilingGrowth({
        ...snapshots([], []),
        matchedPolicyIds: ['charge'],
      }).growth,
    ).toEqual([]);
    expect(
      compareRetryDelayCeilingGrowth({
        ...snapshots([7, 7], [7, 7]),
        matchedPolicyIds: ['charge'],
      }).growth,
    ).toEqual([]);
  });

  it('compares the maximum rather than the schedule shape or a growth formula', () => {
    expect(
      compareRetryDelayCeilingGrowth({
        ...snapshots([2, 9, 4], [9, 1, 8]),
        matchedPolicyIds: ['charge'],
      }).growth,
    ).toEqual([]);
    expect(
      compareRetryDelayCeilingGrowth({
        ...snapshots([3, 4], [3, 12]),
        matchedPolicyIds: ['charge'],
      }).growth[0],
    ).toMatchObject({ beforeMs: 4, afterMs: 12 });
  });

  it('keeps missing, inconsistent, incomplete and unsafe bounds unknown', () => {
    const sample = snapshots();
    const result = compareRetryDelayCeilingGrowth({
      before: {
        ...sample.before,
        policies: [
          policy('base1', [1], { retryDelayBoundsMs: undefined }),
          policy('base1', [1, 1], {
            policyId: 'unsafe',
            retryDelayBoundsMs: [{ max: Number.MAX_SAFE_INTEGER + 1 }, { max: 1 }],
          }),
          policy('base1', [1], { policyId: 'mismatch', totalAttempts: 4 }),
        ],
      },
      after: {
        ...sample.after,
        policies: [
          policy('head1', [2]),
          policy('head1', [2, 2], {
            policyId: 'unsafe',
            retryDelayBoundsMs: [{ max: Number.MAX_SAFE_INTEGER + 1 }, { max: 2 }],
          }),
          policy('head1', [2], { policyId: 'mismatch', totalAttempts: 4 }),
        ],
      },
      matchedPolicyIds: ['charge', 'unsafe', 'mismatch'],
    });
    expect(result.growth).toEqual([]);
    expect(result.unassessable.map(({ policyId, reason }) => [policyId, reason])).toEqual([
      ['charge', 'missing-evidence'],
      ['mismatch', 'inconsistent-attempt-count'],
      ['unsafe', 'unsafe-arithmetic'],
    ]);
    expect(
      compareRetryDelayCeilingGrowth({
        before: { ...sample.before, complete: false },
        after: sample.after,
        matchedPolicyIds: ['charge'],
      }),
    ).toMatchObject({
      status: 'inconclusive',
      growth: [],
      unassessable: [{ reason: 'incomplete-snapshot' }],
    });
  });

  it('rejects duplicate policy and matched identities', () => {
    const sample = snapshots();
    expect(() =>
      compareRetryDelayCeilingGrowth({
        before: { ...sample.before, policies: [policy('base1', [1]), policy('base1', [2])] },
        after: sample.after,
        matchedPolicyIds: ['charge'],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareRetryDelayCeilingGrowth({ ...sample, matchedPolicyIds: ['charge', 'charge'] }),
    ).toThrow('invalid normalized input');
  });

  it('does not compare policies whose trusted source bindings differ', () => {
    const sample = snapshots([3], [12]);
    expect(
      compareRetryDelayCeilingGrowth({
        ...sample,
        after: {
          ...sample.after,
          policies: [
            policy('head1', [12], {
              source: {
                repository: 'acme.payments',
                revision: 'head1',
                path: 'src/other.ts',
                line: 8,
              },
            }),
          ],
        },
        matchedPolicyIds: ['charge'],
      }),
    ).toMatchObject({ growth: [], unassessable: [{ reason: 'incompatible-source' }] });
  });
});
