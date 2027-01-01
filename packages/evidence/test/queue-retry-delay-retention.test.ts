import { describe, expect, it } from 'vitest';
import {
  assessQueueRetryDelayRetention,
  QUEUE_RETRY_DELAY_RETENTION_VERSION,
  type QueueRetryDelayRetentionPolicy,
} from '../src/queue-retry-delay-retention.js';

const source = {
  repository: 'service-repo',
  revision: 'abc1234',
  path: 'infra/orders.yaml',
  line: 12,
};

type PolicyOverrides = {
  [K in keyof QueueRetryDelayRetentionPolicy]?: QueueRetryDelayRetentionPolicy[K] | undefined;
};

function policy(overrides: PolicyOverrides = {}): QueueRetryDelayRetentionPolicy {
  return {
    queueId: 'orders',
    source,
    retentionOrigin: 'enqueue',
    expiryAction: 'prevents-delivery',
    retentionReset: 'does-not-reset',
    retentionMs: 1_000,
    initialDelayMs: 100,
    totalAttempts: 4,
    retryDelayBoundsMs: [200, 400, 500],
    ...overrides,
  } as QueueRetryDelayRetentionPolicy;
}

describe('assessQueueRetryDelayRetention', () => {
  it('finds the first attempt at or beyond expiry, including capped retry delays', () => {
    const result = assessQueueRetryDelayRetention([policy()]);
    expect(result).toMatchObject({
      validatorVersion: QUEUE_RETRY_DELAY_RETENTION_VERSION,
      evidenceLevel: 'model_inferred',
    });
    expect(result.checks[0]).toMatchObject({
      status: 'retry-unreachable',
      totalAttempts: 4,
      firstUnreachableAttempt: 4,
      elapsedAtFirstUnreachableAttemptMs: 1_200,
      elapsedAtLastAttemptMs: 1_200,
    });
  });

  it('treats exact expiry as unreachable and preserves one unit of slack', () => {
    const exact = assessQueueRetryDelayRetention([
      policy({ totalAttempts: 2, retryDelayBoundsMs: [900], retentionMs: 1_000 }),
    ]);
    expect(exact.checks[0]).toMatchObject({
      status: 'retry-unreachable',
      firstUnreachableAttempt: 2,
      elapsedAtFirstUnreachableAttemptMs: 1_000,
    });
    const slack = assessQueueRetryDelayRetention([
      policy({ totalAttempts: 2, retryDelayBoundsMs: [899], retentionMs: 1_000 }),
    ]);
    expect(slack.checks[0]).toMatchObject({
      status: 'fits',
      firstUnreachableAttempt: null,
      elapsedAtLastAttemptMs: 999,
    });
  });

  it('applies initial delay according to the documented retention origin', () => {
    const enqueue = assessQueueRetryDelayRetention([
      policy({ totalAttempts: 1, retryDelayBoundsMs: [], retentionMs: 100 }),
    ]);
    expect(enqueue.checks[0]).toMatchObject({
      status: 'retry-unreachable',
      firstUnreachableAttempt: 1,
      elapsedAtFirstUnreachableAttemptMs: 100,
    });
    const firstDelivery = assessQueueRetryDelayRetention([
      policy({
        retentionOrigin: 'first-delivery',
        totalAttempts: 1,
        retryDelayBoundsMs: [],
        retentionMs: 100,
      }),
    ]);
    expect(firstDelivery.checks[0]).toMatchObject({
      status: 'fits',
      firstUnreachableAttempt: null,
      elapsedAtLastAttemptMs: 0,
    });
  });

  it('handles immediate first delivery and no retries', () => {
    const result = assessQueueRetryDelayRetention([
      policy({ initialDelayMs: 0, totalAttempts: 1, retryDelayBoundsMs: [] }),
    ]);
    expect(result.checks[0]).toMatchObject({
      status: 'fits',
      firstUnreachableAttempt: null,
      elapsedAtLastAttemptMs: 0,
    });
  });

  it('requires explicit expiry and reset semantics', () => {
    for (const [overrides, reason] of [
      [{ expiryAction: 'unknown' }, 'unsupported-expiry-semantics'],
      [{ expiryAction: 'dead-letter' }, 'unsupported-expiry-semantics'],
      [{ retentionOrigin: 'unknown' }, 'unknown-retention-origin'],
      [{ retentionReset: 'unknown' }, 'unknown-retention-reset'],
      [{ retentionReset: undefined }, 'unknown-retention-reset'],
      [{ retentionReset: 'resets-on-retry' }, 'retention-resets-on-retry'],
    ] as const) {
      expect(
        assessQueueRetryDelayRetention([
          policy(overrides as Partial<QueueRetryDelayRetentionPolicy>),
        ]).checks[0],
      ).toMatchObject({ status: 'inconclusive', reason });
    }
  });

  it('responds to changed retention and marks unsafe elapsed time inconclusive', () => {
    expect(
      assessQueueRetryDelayRetention([policy({ retentionMs: 1_201 })]).checks[0],
    ).toMatchObject({ status: 'fits' });
    expect(
      assessQueueRetryDelayRetention([
        policy({
          totalAttempts: 2,
          retryDelayBoundsMs: [Number.MAX_SAFE_INTEGER],
          initialDelayMs: 1,
        }),
      ]).checks[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'unsafe-arithmetic' });
  });

  it('reports incomplete or inconsistent schedules as inconclusive', () => {
    expect(
      assessQueueRetryDelayRetention([policy({ retentionMs: undefined })]).checks[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'incomplete-policy' });
    expect(assessQueueRetryDelayRetention([policy({ totalAttempts: 3 })]).checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'inconsistent-attempt-count',
    });
  });
});
