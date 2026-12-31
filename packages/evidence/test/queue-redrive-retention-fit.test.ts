import { describe, expect, it } from 'vitest';
import {
  assessQueueRedriveRetentionFit,
  QUEUE_REDRIVE_RETENTION_FIT_VERSION,
  type QueueRedriveRetentionPolicy,
} from '../src/queue-redrive-retention-fit.js';

const source = {
  repository: 'service-repo',
  revision: 'abc1234',
  path: 'infra/queues/orders.yaml',
  line: 42,
};

type PolicyOverrides = {
  [K in keyof QueueRedriveRetentionPolicy]?: QueueRedriveRetentionPolicy[K] | undefined;
};

function makePolicy(overrides: PolicyOverrides = {}): QueueRedriveRetentionPolicy {
  const base: QueueRedriveRetentionPolicy = {
    queueId: 'orders-main',
    source,
    attemptSemantics: 'total-attempts-including-initial',
    maxAttempts: 3,
    clockSemantics: 'overlapping',
    retentionMs: 1000,
    attemptWaits: [
      { processingWaitMs: 100, visibilityWaitMs: 200 },
      { processingWaitMs: 100, visibilityWaitMs: 200 },
      { processingWaitMs: 100, visibilityWaitMs: 200 },
    ],
    interveningDelaysMs: [50, 50],
  };
  return { ...base, ...overrides } as QueueRedriveRetentionPolicy;
}

describe('assessQueueRedriveRetentionFit', () => {
  it('reports safe headroom when mandatory waits fit within retention', () => {
    const result = assessQueueRedriveRetentionFit([makePolicy()]);
    expect(result.validatorVersion).toBe(QUEUE_REDRIVE_RETENTION_FIT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.checks).toEqual([
      {
        queueId: 'orders-main',
        source,
        evidenceLevel: 'model_inferred',
        validatorVersion: QUEUE_REDRIVE_RETENTION_FIT_VERSION,
        status: 'fits',
        totalAttempts: 3,
        earliestRedriveMs: 700,
        retentionMs: 1000,
        headroomMs: 300,
        excessMs: 0,
        exactExpiry: false,
        firstUnreachableAttempt: null,
      },
    ]);
  });

  it('flags exact expiry with zero headroom and identifies the final attempt', () => {
    const result = assessQueueRedriveRetentionFit([makePolicy({ retentionMs: 700 })]);
    expect(result.checks[0]).toMatchObject({
      status: 'consumes-retention',
      totalAttempts: 3,
      earliestRedriveMs: 700,
      retentionMs: 700,
      headroomMs: 0,
      excessMs: 0,
      exactExpiry: true,
      firstUnreachableAttempt: 3,
    });
  });

  it('handles a one-attempt policy under both attempt semantic conventions', () => {
    const total = assessQueueRedriveRetentionFit([
      makePolicy({
        attemptSemantics: 'total-attempts-including-initial',
        maxAttempts: 1,
        attemptWaits: [{ processingWaitMs: 120, visibilityWaitMs: 80 }],
        interveningDelaysMs: [],
        retentionMs: 250,
      }),
    ]);
    expect(total.checks[0]).toMatchObject({
      status: 'fits',
      totalAttempts: 1,
      earliestRedriveMs: 120,
      headroomMs: 130,
      excessMs: 0,
      exactExpiry: false,
      firstUnreachableAttempt: null,
    });

    const retries = assessQueueRedriveRetentionFit([
      makePolicy({
        queueId: 'orders-retries',
        attemptSemantics: 'retries-after-initial',
        maxAttempts: 0,
        attemptWaits: [{ processingWaitMs: 120, visibilityWaitMs: 80 }],
        interveningDelaysMs: [],
        retentionMs: 100,
      }),
    ]);
    expect(retries.checks[0]).toMatchObject({
      status: 'consumes-retention',
      totalAttempts: 1,
      earliestRedriveMs: 120,
      headroomMs: 0,
      excessMs: 20,
      exactExpiry: false,
      firstUnreachableAttempt: 1,
    });
  });

  it('handles variable waits across attempts and finds the first unreachable attempt', () => {
    const result = assessQueueRedriveRetentionFit([
      makePolicy({
        maxAttempts: 4,
        clockSemantics: 'overlapping',
        retentionMs: 500,
        attemptWaits: [
          { processingWaitMs: 50, visibilityWaitMs: 100 }, // ends at 100
          { processingWaitMs: 180, visibilityWaitMs: 120 }, // delay 60 -> starts 160, ends 340
          { processingWaitMs: 100, visibilityWaitMs: 100 }, // delay 80 -> starts 420, ends 520 (reaches 500)
          { processingWaitMs: 200, visibilityWaitMs: 200 }, // delay 40 -> starts 560, ends 760
        ],
        interveningDelaysMs: [60, 80, 40],
      }),
    ]);

    expect(result.checks[0]).toMatchObject({
      status: 'consumes-retention',
      totalAttempts: 4,
      earliestRedriveMs: 760,
      retentionMs: 500,
      headroomMs: 0,
      excessMs: 260,
      exactExpiry: false,
      firstUnreachableAttempt: 3,
    });
  });

  it('avoids double counting overlapping waits including optional overlapping retry delay', () => {
    const overlapping = assessQueueRedriveRetentionFit([
      makePolicy({
        maxAttempts: 2,
        clockSemantics: 'overlapping',
        delayOverlapsVisibility: true,
        retentionMs: 400,
        attemptWaits: [
          { processingWaitMs: 100, visibilityWaitMs: 200 },
          { processingWaitMs: 150, visibilityWaitMs: 100 },
        ],
        interveningDelaysMs: [120],
      }),
    ]);
    // Step 1: max(100, 200, 120) = 200; Step 2: max(150, 100) = 150; Total = 350
    expect(overlapping.checks[0]).toMatchObject({
      status: 'fits',
      earliestRedriveMs: 350,
      headroomMs: 50,
    });

    const sequential = assessQueueRedriveRetentionFit([
      makePolicy({
        maxAttempts: 2,
        clockSemantics: 'sequential',
        retentionMs: 400,
        attemptWaits: [
          { processingWaitMs: 100, visibilityWaitMs: 200 },
          { processingWaitMs: 150, visibilityWaitMs: 100 },
        ],
        interveningDelaysMs: [120],
      }),
    ]);
    // Step 1: 100 + 200 + 120 = 420; Step 2: 150 + 100 = 250; Total = 670
    expect(sequential.checks[0]).toMatchObject({
      status: 'consumes-retention',
      earliestRedriveMs: 670,
      excessMs: 270,
      firstUnreachableAttempt: 2,
    });
  });

  it('evaluates retries-after-initial attempt semantics with intervening delays', () => {
    const result = assessQueueRedriveRetentionFit([
      makePolicy({
        attemptSemantics: 'retries-after-initial',
        maxAttempts: 2,
        retentionMs: 800,
      }),
    ]);
    // 2 retries after initial = 3 total attempts
    expect(result.checks[0]).toMatchObject({
      status: 'fits',
      totalAttempts: 3,
      earliestRedriveMs: 700,
      headroomMs: 100,
    });
  });

  it('marks unspecified clock or attempt semantics as inconclusive', () => {
    const unspecifiedClock = assessQueueRedriveRetentionFit([
      makePolicy({ clockSemantics: 'unspecified' }),
    ]);
    expect(unspecifiedClock.checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unspecified-clock-semantics',
    });

    const missingClock = assessQueueRedriveRetentionFit([
      makePolicy({ clockSemantics: undefined }),
    ]);
    expect(missingClock.checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unspecified-clock-semantics',
    });

    const unknownAttempts = assessQueueRedriveRetentionFit([
      makePolicy({ attemptSemantics: 'unknown' }),
    ]);
    expect(unknownAttempts.checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unspecified-attempt-semantics',
    });
  });

  it('evaluates independent queues separately and sorts output deterministically', () => {
    const queueA = makePolicy({
      queueId: 'alpha-queue',
      retentionMs: 1000,
      source: { ...source, path: 'infra/queues/alpha.yaml', line: 10 },
    });
    const queueB = makePolicy({
      queueId: 'beta-queue',
      retentionMs: 400,
      source: { ...source, path: 'infra/queues/beta.yaml', line: 20 },
    });

    const forward = assessQueueRedriveRetentionFit([queueA, queueB]);
    const reversed = assessQueueRedriveRetentionFit([queueB, queueA]);

    expect(forward).toEqual(reversed);
    expect(forward.checks.map((check) => check.queueId)).toEqual(['alpha-queue', 'beta-queue']);
    expect(forward.checks[0]).toMatchObject({ status: 'fits', headroomMs: 300 });
    expect(forward.checks[1]).toMatchObject({
      status: 'consumes-retention',
      excessMs: 300,
      firstUnreachableAttempt: 2,
    });
  });

  it('flags arithmetic overflow as inconclusive without returning corrupt numbers', () => {
    const waitOverflow = assessQueueRedriveRetentionFit([
      makePolicy({
        maxAttempts: 2,
        clockSemantics: 'overlapping',
        attemptWaits: [
          { processingWaitMs: Number.MAX_SAFE_INTEGER, visibilityWaitMs: 0 },
          { processingWaitMs: 1, visibilityWaitMs: 0 },
        ],
        interveningDelaysMs: [0],
      }),
    ]);
    expect(waitOverflow.checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unsafe-arithmetic',
    });

    const retryCountOverflow = assessQueueRedriveRetentionFit([
      makePolicy({
        attemptSemantics: 'retries-after-initial',
        maxAttempts: Number.MAX_SAFE_INTEGER,
      }),
    ]);
    expect(retryCountOverflow.checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unsafe-arithmetic',
    });
  });

  it('marks incomplete or inconsistent policies as inconclusive', () => {
    const cases = [
      { overrides: { retentionMs: undefined }, reason: 'incomplete-policy' },
      { overrides: { maxAttempts: undefined }, reason: 'incomplete-policy' },
      { overrides: { maxAttempts: 0 }, reason: 'incomplete-policy' },
      { overrides: { attemptWaits: undefined }, reason: 'incomplete-policy' },
      { overrides: { interveningDelaysMs: undefined }, reason: 'incomplete-policy' },
      {
        overrides: {
          attemptWaits: [{ processingWaitMs: 10, visibilityWaitMs: 10 }],
        },
        reason: 'inconsistent-attempt-count',
      },
      {
        overrides: { interveningDelaysMs: [10] },
        reason: 'inconsistent-attempt-count',
      },
      {
        overrides: {
          attemptWaits: [
            { processingWaitMs: -1, visibilityWaitMs: 10 },
            { processingWaitMs: 10, visibilityWaitMs: 10 },
            { processingWaitMs: 10, visibilityWaitMs: 10 },
          ],
        },
        reason: 'incomplete-policy',
      },
      {
        overrides: { interveningDelaysMs: [10, Number.NaN] },
        reason: 'incomplete-policy',
      },
    ] as const;

    for (const testCase of cases) {
      const result = assessQueueRedriveRetentionFit([makePolicy(testCase.overrides)]);
      expect(result.checks[0]).toMatchObject({
        status: 'inconclusive',
        reason: testCase.reason,
      });
    }
  });

  it('rejects malformed structural inputs and enforces input bounds', () => {
    expect(() =>
      assessQueueRedriveRetentionFit(null as unknown as QueueRedriveRetentionPolicy[]),
    ).toThrow('invalid normalized input');
    expect(() => assessQueueRedriveRetentionFit(Array(1001).fill(makePolicy()))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      assessQueueRedriveRetentionFit([null as unknown as QueueRedriveRetentionPolicy]),
    ).toThrow('invalid normalized input');
    expect(() => assessQueueRedriveRetentionFit([makePolicy({ queueId: '' })])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      assessQueueRedriveRetentionFit([
        makePolicy({ source: { ...source, path: '../escape.yaml' } }),
      ]),
    ).toThrow('invalid normalized input');
    expect(() =>
      assessQueueRedriveRetentionFit([makePolicy({ source: { ...source, line: 0 } })]),
    ).toThrow('invalid normalized input');
    expect(() => assessQueueRedriveRetentionFit([makePolicy({ maxAttempts: 1001 })])).toThrow(
      'invalid normalized input',
    );
  });

  it('does not mutate caller inputs and copies source attribution', () => {
    const input = makePolicy();
    const snapshot = structuredClone(input);
    const result = assessQueueRedriveRetentionFit([input]);
    expect(input).toEqual(snapshot);
    expect(result.checks[0]?.source).not.toBe(input.source);
    expect(result.checks[0]?.source).toEqual(input.source);
  });
});
