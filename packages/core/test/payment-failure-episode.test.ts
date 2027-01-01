import { describe, expect, it } from 'vitest';
import {
  InMemoryPaymentFailureEpisodeStore,
  observePaymentFailureEpisode,
  type PaymentFailureEpisodeInput,
  type PaymentFailureEpisodeStore,
} from '../src/payment-failure-episode.js';

const input: PaymentFailureEpisodeInput = {
  billingAccountId: 'account-a',
  failure: { episodeId: 'failure-a', failedAt: 1000 },
  graceDurationMs: 100,
  priorAccess: 'full',
  now: 1000,
  recovery: null,
};

describe('payment failure episode handoff', () => {
  it('retains the original failure and access, expires at the boundary, and keeps history read-only', async () => {
    const store = new InMemoryPaymentFailureEpisodeStore();
    const first = await observePaymentFailureEpisode(input, store);
    const replay = await observePaymentFailureEpisode(
      { ...input, now: 1100, failure: { ...input.failure, failedAt: 1050 }, priorAccess: 'none' },
      store,
    );
    expect(first).toMatchObject({
      failedAt: 1000,
      priorAccess: 'full',
      status: 'grace',
      access: 'full',
      history: 'read-only',
    });
    expect(replay).toMatchObject({
      failedAt: 1000,
      priorAccess: 'full',
      status: 'expired',
      access: 'read-only',
    });
    expect(replay.notificationQueued).toBe(true);
  });

  it('queues exactly one notification for racing duplicate observations', async () => {
    const store = new InMemoryPaymentFailureEpisodeStore();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => observePaymentFailureEpisode(input, store)),
    );
    expect(results.filter((result) => result.notification !== null)).toHaveLength(1);
    expect(results.every((result) => result.notificationQueued)).toBe(true);
  });

  it('applies zero grace immediately and preserves prior restrictions', async () => {
    for (const priorAccess of ['full', 'read-only', 'none'] as const) {
      const result = await observePaymentFailureEpisode(
        { ...input, graceDurationMs: 0, priorAccess },
        new InMemoryPaymentFailureEpisodeStore(),
      );
      expect(result.status).toBe('expired');
      expect(result.access).toBe(priorAccess === 'full' ? 'read-only' : priorAccess);
    }
  });

  it('latches recovery so a late failure redelivery cannot undo it', async () => {
    const store = new InMemoryPaymentFailureEpisodeStore();
    await observePaymentFailureEpisode(input, store);
    const recovered = await observePaymentFailureEpisode(
      { ...input, now: 1200, recovery: { observedAt: 1150 } },
      store,
    );
    const late = await observePaymentFailureEpisode(
      { ...input, now: 1300, priorAccess: 'none' },
      store,
    );
    expect(recovered.status).toBe('recovered');
    expect(late).toMatchObject({ status: 'recovered', access: 'full', recoveryObservedAt: 1150 });
  });

  it('starts a new episode independently for the same account', async () => {
    const store = new InMemoryPaymentFailureEpisodeStore();
    const first = await observePaymentFailureEpisode(input, store);
    const second = await observePaymentFailureEpisode(
      { ...input, failure: { episodeId: 'failure-b', failedAt: 1200 }, now: 1200 },
      store,
    );
    expect(first.notification).not.toBeNull();
    expect(second.notification).not.toBeNull();
    expect(second.failedAt).toBe(1200);
  });

  it('does not expose an uncommitted state or lose the intent after an interrupted commit', async () => {
    const backing = new InMemoryPaymentFailureEpisodeStore();
    let interrupt = true;
    const store: PaymentFailureEpisodeStore = {
      async transact(key, update) {
        if (interrupt) {
          interrupt = false;
          update(null);
          throw new Error('commit interrupted');
        }
        return backing.transact(key, update);
      },
    };
    await expect(observePaymentFailureEpisode(input, store)).rejects.toThrow('commit interrupted');
    expect(backing.get(JSON.stringify(['account-a', 'failure-a']))).toBeNull();
    const retry = await observePaymentFailureEpisode(input, store);
    expect(retry.notification).not.toBeNull();
    expect(backing.get(JSON.stringify(['account-a', 'failure-a']))).toEqual(retry);
  });
});
