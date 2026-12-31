import { describe, expect, it } from 'vitest';
import {
  evaluatePaymentGraceWithOutbox,
  type GraceNotificationIntent,
  type GraceNotificationTransaction,
  type PaymentGraceEpisode,
  type PaymentGraceOutbox,
} from '../src/grace-notification-outbox.js';

const episode: PaymentGraceEpisode = {
  billingAccountId: 'account-a',
  episodeId: 'failure-a',
  failedAt: 1000,
  graceDurationMs: 100,
  recovery: null,
};

class SerializedMemoryOutbox implements PaymentGraceOutbox {
  episode: PaymentGraceEpisode | null = episode;
  readonly intents: GraceNotificationIntent[] = [];
  readonly keys = new Set<string>();
  failCommit = false;
  loseNextAcknowledgement = false;
  private tail: Promise<void> = Promise.resolve();

  async transaction<T>(work: (tx: GraceNotificationTransaction) => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.tail;
    this.tail = new Promise<void>((resolve) => (release = resolve));
    await previous;
    const stagedKeys = new Set(this.keys);
    const stagedIntents = [...this.intents];
    const tx: GraceNotificationTransaction = {
      readEpisode: async (accountId, episodeId) =>
        this.episode?.billingAccountId === accountId && this.episode.episodeId === episodeId
          ? { ...this.episode }
          : null,
      listNotificationKeys: async (accountId, episodeId) =>
        [...stagedKeys].filter((key) => key === JSON.stringify([accountId, episodeId])),
      enqueue: async (intent) => {
        if (stagedKeys.has(intent.key)) return false;
        stagedKeys.add(intent.key);
        stagedIntents.push(intent);
        return true;
      },
    };
    try {
      const result = await work(tx);
      if (this.failCommit) {
        this.failCommit = false;
        throw new Error('commit failed');
      }
      this.keys.clear();
      for (const key of stagedKeys) this.keys.add(key);
      this.intents.splice(0, this.intents.length, ...stagedIntents);
      if (this.loseNextAcknowledgement) {
        this.loseNextAcknowledgement = false;
        throw new Error('acknowledgement lost');
      }
      return result;
    } finally {
      release();
    }
  }
}

describe('transactional payment grace notification outbox', () => {
  it('serializes racing evaluators and enqueues one billing-owner reference', async () => {
    const outbox = new SerializedMemoryOutbox();
    const evaluate = () =>
      evaluatePaymentGraceWithOutbox(outbox, {
        billingAccountId: episode.billingAccountId,
        episodeId: episode.episodeId,
        priorAccess: 'full',
        now: 1000,
      });
    const results = await Promise.all([evaluate(), evaluate()]);

    expect(results.map((result) => result.notificationEnqueued).sort()).toEqual([false, true]);
    expect(outbox.intents).toEqual([
      {
        kind: 'billing-owner-payment-failed',
        key: JSON.stringify(['account-a', 'failure-a']),
        billingAccountId: 'account-a',
        episodeId: 'failure-a',
      },
    ]);
  });

  it('leaves no intent after a failed commit and enqueues on retry', async () => {
    const outbox = new SerializedMemoryOutbox();
    outbox.failCommit = true;
    const input = {
      billingAccountId: episode.billingAccountId,
      episodeId: episode.episodeId,
      priorAccess: 'full' as const,
      now: 1000,
    };
    await expect(evaluatePaymentGraceWithOutbox(outbox, input)).rejects.toThrow('commit failed');
    expect(outbox.intents).toHaveLength(0);
    expect((await evaluatePaymentGraceWithOutbox(outbox, input)).notificationEnqueued).toBe(true);
    expect(outbox.intents).toHaveLength(1);
  });

  it('deduplicates when commit succeeds but its acknowledgement is lost', async () => {
    const outbox = new SerializedMemoryOutbox();
    outbox.loseNextAcknowledgement = true;
    const input = {
      billingAccountId: episode.billingAccountId,
      episodeId: episode.episodeId,
      priorAccess: 'full' as const,
      now: 1000,
    };
    await expect(evaluatePaymentGraceWithOutbox(outbox, input)).rejects.toThrow(
      'acknowledgement lost',
    );
    expect((await evaluatePaymentGraceWithOutbox(outbox, input)).notificationEnqueued).toBe(false);
    expect(outbox.intents).toHaveLength(1);
  });

  it('reuses original failure time and duration on recovery retry and only exposes read-only history', async () => {
    const outbox = new SerializedMemoryOutbox();
    const input = {
      billingAccountId: episode.billingAccountId,
      episodeId: episode.episodeId,
      priorAccess: 'none' as const,
      now: 1200,
    };
    outbox.loseNextAcknowledgement = true;
    await expect(evaluatePaymentGraceWithOutbox(outbox, input)).rejects.toThrow();
    outbox.episode = { ...episode, recovery: { observedAt: 1150 } };
    const recovered = await evaluatePaymentGraceWithOutbox(outbox, input);
    expect(recovered).toMatchObject({ status: 'recovered', access: 'none', history: 'read-only' });
    expect(recovered.expiresAt).toBe(1100);
    expect(recovered.notificationEnqueued).toBe(false);
    expect(outbox.intents).toHaveLength(1);
  });

  it('does not increase access at expiry or after recovery and still permits the verified scoped episode history', async () => {
    const outbox = new SerializedMemoryOutbox();
    const atExpiry = await evaluatePaymentGraceWithOutbox(outbox, {
      billingAccountId: episode.billingAccountId,
      episodeId: episode.episodeId,
      priorAccess: 'read-only',
      now: 1100,
    });
    expect(atExpiry).toMatchObject({
      status: 'expired',
      access: 'read-only',
      history: 'read-only',
    });
    outbox.episode = { ...episode, recovery: { observedAt: 1150 } };
    const onRecovery = await evaluatePaymentGraceWithOutbox(outbox, {
      billingAccountId: episode.billingAccountId,
      episodeId: episode.episodeId,
      priorAccess: 'none',
      now: 1200,
    });
    expect(onRecovery).toMatchObject({ status: 'recovered', access: 'none', history: 'read-only' });
  });

  it('refuses a missing or mismatched episode without enqueueing', async () => {
    const outbox = new SerializedMemoryOutbox();
    await expect(
      evaluatePaymentGraceWithOutbox(outbox, {
        billingAccountId: 'account-b',
        episodeId: episode.episodeId,
        priorAccess: 'full',
        now: 1000,
      }),
    ).rejects.toThrow('Verified payment failure episode not found');
    outbox.episode = { ...episode, failedAt: 1001 };
    await expect(
      evaluatePaymentGraceWithOutbox(outbox, {
        billingAccountId: episode.billingAccountId,
        episodeId: episode.episodeId,
        priorAccess: 'full',
        now: 1000,
      }),
    ).rejects.toThrow();
    expect(outbox.intents).toHaveLength(0);
  });
});
