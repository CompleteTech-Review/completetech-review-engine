import { describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { decideDeliveryRedrive, type RedriveInput } from '../src/delivery-redrive-policy.js';
import { sweepDeliveries, type DeliveryHistory } from '../src/delivery-sweep.js';

const failure = (attemptId: string, completedAt: number) => ({
  attemptId,
  completedAt,
  outcome: 'failed' as const,
});

const policyInput = (attempts: RedriveInput['attempts']): RedriveInput => ({
  app: 'review',
  deliveryId: 42,
  attempts,
  unresolvedRequestIds: [],
  now: 10_000,
  baseDelayMs: 100,
  maxDelayMs: 400,
});

const delivery = (id: number): Delivery => ({
  id,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});

describe('delivery attempt identities', () => {
  it('rejects whitespace variants before they can cross the three failure threshold', () => {
    const attempts = [failure('a', 100), failure(' a', 200), failure('a ', 300)];
    expect(() => decideDeliveryRedrive(policyInput(attempts))).toThrow('Invalid attempt evidence');
    expect(() =>
      decideDeliveryRedrive({ ...policyInput([failure('a', 100)]), unresolvedRequestIds: [' a'] }),
    ).toThrow('Invalid request identity');
  });

  it('keeps exact duplicate evidence idempotent and preserves conflict rejection', () => {
    const repeated = failure('same', 500);
    expect(decideDeliveryRedrive(policyInput([repeated, { ...repeated }]))).toMatchObject({
      failureCount: 1,
      alert: false,
    });
    expect(() => decideDeliveryRedrive(policyInput([repeated, failure('same', 600)]))).toThrow(
      'Conflicting attempt evidence',
    );
  });

  it('counts malformed history as unavailable and continues a sweep for valid delivery history', async () => {
    const list = vi.fn(async (app: App) => (app === 'review' ? [delivery(1), delivery(2)] : []));
    const sink = { record: vi.fn(async () => {}) };
    const readHistory = vi.fn(async (_app: App, id: number): Promise<DeliveryHistory> =>
      id === 1
        ? {
            attempts: [failure('a', 100), failure(' a', 200), failure('a ', 300)],
            unresolvedRequestIds: [],
          }
        : {
            attempts: [failure('x', 100), failure('y', 200), failure('z', 300)],
            unresolvedRequestIds: [],
          },
    );
    const claimAndRedrive = vi.fn(async (): Promise<'accepted'> => 'accepted');
    const notifyAlert = vi.fn();

    await expect(
      sweepDeliveries({
        list,
        sink,
        readHistory,
        claimAndRedrive,
        notifyAlert,
        now: 10_000,
        baseDelayMs: 100,
        maxDelayMs: 400,
      }),
    ).resolves.toEqual({
      observedFailures: 2,
      acceptedRequests: 1,
      alertConditions: 1,
      unavailableWork: 1,
    });
    expect(claimAndRedrive).toHaveBeenCalledTimes(1);
    expect(claimAndRedrive).toHaveBeenCalledWith('review', 2);
    expect(notifyAlert).toHaveBeenCalledTimes(1);
    expect(notifyAlert).toHaveBeenCalledWith({ app: 'review', deliveryId: 2, failureCount: 3 });
  });
});
