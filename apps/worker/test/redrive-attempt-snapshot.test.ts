import { describe, expect, it } from 'vitest';
import {
  decideDeliveryRedrive,
  type ConfirmedDeliveryAttempt,
  type RedriveInput,
} from '../src/delivery-redrive-policy.js';

const baseInput = (attempts: readonly ConfirmedDeliveryAttempt[]): RedriveInput => ({
  app: 'review',
  deliveryId: 42,
  attempts,
  unresolvedRequestIds: [],
  now: 1000,
  baseDelayMs: 100,
  maxDelayMs: 250,
});

describe('delivery redrive attempt snapshots', () => {
  it('uses validated values when a later row mutates an earlier failure object', () => {
    const first: ConfirmedDeliveryAttempt = {
      attemptId: 'a',
      completedAt: 500,
      outcome: 'failed',
    };
    const second: ConfirmedDeliveryAttempt = {
      attemptId: 'b',
      completedAt: 600,
      outcome: 'failed',
    };
    const third: ConfirmedDeliveryAttempt = {
      attemptId: 'c',
      completedAt: 700,
      get outcome(): 'failed' | 'succeeded' {
        // Mutate the earlier row after it has already been validated.
        first.outcome = 'succeeded';
        first.completedAt = 9999;
        return 'failed';
      },
    };

    const decision = decideDeliveryRedrive(baseInput([first, second, third]));
    expect(decision).toEqual({
      app: 'review',
      deliveryId: 42,
      failureCount: 3,
      alert: true,
      kind: 'retry',
      retryAt: 950,
    });
  });

  it('reads each attempt field once even when completedAt changes on subsequent reads', () => {
    let reads = 0;
    const volatile: ConfirmedDeliveryAttempt = {
      attemptId: 'volatile',
      get completedAt() {
        reads += 1;
        return reads === 1 ? 800 : 1200;
      },
      outcome: 'failed',
    };

    const decision = decideDeliveryRedrive(baseInput([volatile]));
    expect(reads).toBe(1);
    expect(decision).toEqual({
      app: 'review',
      deliveryId: 42,
      failureCount: 1,
      alert: false,
      kind: 'retry',
      retryAt: 900,
    });
  });

  it('reads attemptId and outcome once per record', () => {
    let idReads = 0;
    let outcomeReads = 0;
    const attempt: ConfirmedDeliveryAttempt = {
      get attemptId() {
        idReads += 1;
        return idReads === 1 ? 'a' : 'tampered';
      },
      completedAt: 500,
      get outcome() {
        outcomeReads += 1;
        return outcomeReads === 1 ? 'failed' : 'succeeded';
      },
    };

    const decision = decideDeliveryRedrive(baseInput([attempt]));
    expect(idReads).toBe(1);
    expect(outcomeReads).toBe(1);
    expect(decision).toEqual({
      app: 'review',
      deliveryId: 42,
      failureCount: 1,
      alert: false,
      kind: 'retry',
      retryAt: 600,
    });
  });

  it('returns succeeded when a validated success exists alongside unresolved request ids', () => {
    const failure: ConfirmedDeliveryAttempt = {
      attemptId: 'a',
      completedAt: 500,
      outcome: 'failed',
    };
    const success: ConfirmedDeliveryAttempt = {
      attemptId: 'b',
      completedAt: 600,
      outcome: 'succeeded',
    };
    const mutating: ConfirmedDeliveryAttempt = {
      attemptId: 'c',
      completedAt: 700,
      get outcome(): 'failed' | 'succeeded' {
        success.outcome = 'failed';
        return 'failed';
      },
    };

    const decision = decideDeliveryRedrive({
      ...baseInput([failure, success, mutating]),
      unresolvedRequestIds: ['pending-request'],
    });
    expect(decision).toEqual({
      app: 'review',
      deliveryId: 42,
      failureCount: 2,
      alert: false,
      kind: 'succeeded',
    });
  });

  it('alerts after three distinct failures at the capped exponential backoff threshold', () => {
    const attempts: ConfirmedDeliveryAttempt[] = [
      { attemptId: 'a', completedAt: 500, outcome: 'failed' },
      { attemptId: 'b', completedAt: 600, outcome: 'failed' },
      { attemptId: 'c', completedAt: 900, outcome: 'failed' },
    ];
    expect(decideDeliveryRedrive({ ...baseInput(attempts), now: 1149 })).toEqual({
      app: 'review',
      deliveryId: 42,
      failureCount: 3,
      alert: true,
      kind: 'wait',
      retryAt: 1150,
    });
    expect(decideDeliveryRedrive({ ...baseInput(attempts), now: 1150 })).toEqual({
      app: 'review',
      deliveryId: 42,
      failureCount: 3,
      alert: true,
      kind: 'retry',
      retryAt: 1150,
    });
  });

  it('keeps duplicate identical attempts idempotent and rejects conflicting replays', () => {
    const first: ConfirmedDeliveryAttempt = {
      attemptId: 'a',
      completedAt: 500,
      outcome: 'failed',
    };
    const second: ConfirmedDeliveryAttempt = {
      attemptId: 'b',
      completedAt: 600,
      outcome: 'failed',
    };

    expect(decideDeliveryRedrive(baseInput([second, first, { ...second }, { ...first }]))).toEqual(
      decideDeliveryRedrive(baseInput([first, second])),
    );

    expect(() =>
      decideDeliveryRedrive(
        baseInput([first, { attemptId: 'a', completedAt: 500, outcome: 'succeeded' }]),
      ),
    ).toThrow('Conflicting attempt evidence');
  });

  it('fails closed on malformed attempt values and unsafe retry times', () => {
    const malformed: unknown[] = [
      null,
      undefined,
      'not-an-object',
      { attemptId: '', completedAt: 500, outcome: 'failed' },
      { attemptId: ' a', completedAt: 500, outcome: 'failed' },
      { attemptId: 'a ', completedAt: 500, outcome: 'failed' },
      { attemptId: 'a', completedAt: -1, outcome: 'failed' },
      { attemptId: 'a', completedAt: 1.5, outcome: 'failed' },
      { attemptId: 'a', completedAt: Number.NaN, outcome: 'failed' },
      { attemptId: 'a', completedAt: 1001, outcome: 'failed' },
      { attemptId: 'a', completedAt: 500, outcome: 'pending' },
    ];

    for (const attempt of malformed) {
      expect(() => decideDeliveryRedrive(baseInput([attempt as ConfirmedDeliveryAttempt]))).toThrow(
        'Invalid attempt evidence',
      );
    }

    expect(() =>
      decideDeliveryRedrive({
        ...baseInput([
          {
            attemptId: 'a',
            completedAt: Number.MAX_SAFE_INTEGER,
            outcome: 'failed',
          },
        ]),
        now: Number.MAX_SAFE_INTEGER,
      }),
    ).toThrow('Retry time exceeds safe integer range');
  });
});
