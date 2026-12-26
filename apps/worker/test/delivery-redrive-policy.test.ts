import { describe, expect, it } from 'vitest';
import { decideDeliveryRedrive, type RedriveInput } from '../src/delivery-redrive-policy.js';

const failure = (attemptId: string, completedAt: number) => ({
  attemptId,
  completedAt,
  outcome: 'failed' as const,
});
const input = (attempts: RedriveInput['attempts']): RedriveInput => ({
  app: 'review',
  deliveryId: 42,
  attempts,
  unresolvedRequestIds: [],
  now: 1000,
  baseDelayMs: 100,
  maxDelayMs: 250,
});

describe('delivery redrive decision', () => {
  it('waits until the exact exponential threshold and caps the delay', () => {
    const first = input([failure('a', 1000)]);
    expect(decideDeliveryRedrive(first)).toMatchObject({
      kind: 'wait',
      retryAt: 1100,
      alert: false,
    });
    expect(decideDeliveryRedrive({ ...first, now: 1099 }).kind).toBe('wait');
    expect(decideDeliveryRedrive({ ...first, now: 1100 })).toMatchObject({
      kind: 'retry',
      alert: false,
    });
    const second = input([failure('a', 500), failure('b', 800)]);
    expect(decideDeliveryRedrive(second)).toMatchObject({
      kind: 'retry',
      retryAt: 1000,
      alert: false,
    });
    const third = input([failure('a', 500), failure('b', 600), failure('c', 900)]);
    expect(decideDeliveryRedrive(third)).toMatchObject({
      kind: 'wait',
      retryAt: 1150,
      alert: true,
    });
  });

  it('deduplicates replayed attempts and is independent of record order', () => {
    const a = failure('a', 500),
      b = failure('b', 600);
    const request = input([b, a, b, a]);
    expect(decideDeliveryRedrive(request)).toEqual(decideDeliveryRedrive(input([a, b])));
    expect(decideDeliveryRedrive(request)).toMatchObject({
      failureCount: 2,
      alert: false,
      retryAt: 800,
    });
    expect(decideDeliveryRedrive({ ...request, app: 'planner' })).toMatchObject({
      app: 'planner',
      deliveryId: 42,
    });
  });

  it('holds ambiguous requests until authoritative evidence is supplied', () => {
    const request = { ...input([failure('a', 500)]), unresolvedRequestIds: ['b'] };
    expect(decideDeliveryRedrive(request)).toMatchObject({ kind: 'unresolved', alert: false });
    expect(decideDeliveryRedrive({ ...request, now: 100000 }).kind).toBe('unresolved');
    expect(
      decideDeliveryRedrive({ ...request, attempts: [failure('a', 500), failure('b', 900)] }),
    ).toMatchObject({ kind: 'wait', retryAt: 1100, failureCount: 2 });
    expect(decideDeliveryRedrive({ ...request, unresolvedRequestIds: [] }).kind).toBe('retry');
  });

  it('ends scheduling after a successful redelivery, including a replay', () => {
    const success = { attemptId: 'b', completedAt: 900, outcome: 'succeeded' as const };
    expect(
      decideDeliveryRedrive({
        ...input([failure('a', 500), success, success]),
        unresolvedRequestIds: ['b'],
      }),
    ).toMatchObject({ kind: 'succeeded', failureCount: 1, alert: false });
  });

  it('rejects inconsistent and invalid evidence or configuration', () => {
    const original = input([failure('a', 500)]);
    for (const bad of [
      { ...original, attempts: [] },
      { ...original, attempts: [failure('a', 500), failure('a', 600)] },
      { ...original, attempts: [failure('a', 1001)] },
      { ...original, attempts: [failure('', 500)] },
      { ...original, unresolvedRequestIds: [''] },
      { ...original, baseDelayMs: 0 },
      { ...original, maxDelayMs: 99 },
      { ...original, now: NaN },
      { ...original, deliveryId: 0 },
      { ...original, app: 'other' },
      {
        ...original,
        attempts: [failure('a', 500), { attemptId: 'b', completedAt: 600, outcome: 'unknown' }],
      },
    ])
      expect(() => decideDeliveryRedrive(bad as RedriveInput)).toThrow();
  });
});
