import { describe, expect, it } from 'vitest';
import { QueueError, type Reference } from '../src/protocol.js';
import { OutboxDispatcher, type OutboxLease, type OutboxStore } from '../src/outbox-dispatcher.js';

const reference: Reference = { version: 1, id: 'restart-reference' };

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

class StatefulOutbox implements OutboxStore {
  now = 0;
  owner: string | undefined;
  epoch = 0n;
  leaseUntil = 0;
  nextAttemptAt = 0;
  confirmed = false;
  attempt = 0;
  beforeConfirm: (() => Promise<void>) | undefined;

  async claim({
    owner,
    limit,
    leaseMs,
    reference: requested,
  }: Parameters<OutboxStore['claim']>[0]) {
    if (limit < 1 || (requested && requested.id !== reference.id)) return [];
    if (this.confirmed || this.now < this.nextAttemptAt) return [];
    if (this.owner && this.now < this.leaseUntil) return [];
    this.owner = owner;
    this.epoch++;
    this.leaseUntil = this.now + leaseMs;
    this.attempt++;
    return [
      {
        reference,
        tenantId: 'test-tenant',
        owner,
        epoch: this.epoch.toString(),
        attempt: this.attempt,
      },
    ];
  }

  async confirm(lease: OutboxLease): Promise<boolean> {
    await this.beforeConfirm?.();
    if (!this.isCurrent(lease)) return false;
    this.confirmed = true;
    this.owner = undefined;
    return true;
  }

  async defer(
    lease: OutboxLease,
    retry: { delayMs: number; outcome: 'failed' | 'unknown' },
  ): Promise<boolean> {
    void retry.outcome;
    if (!this.isCurrent(lease)) return false;
    this.nextAttemptAt = this.now + retry.delayMs;
    this.owner = undefined;
    return true;
  }

  private isCurrent(lease: OutboxLease): boolean {
    return (
      !this.confirmed &&
      this.owner === lease.owner &&
      this.epoch.toString() === lease.epoch &&
      this.now < this.leaseUntil
    );
  }
}

describe('outbox recovery across dispatcher replacement', () => {
  it('fences a stalled confirmation after a replacement reclaims and confirms the same reference', async () => {
    const store = new StatefulOutbox();
    const oldConfirmEntered = gate();
    const releaseOldConfirm = gate();
    store.beforeConfirm = async () => {
      oldConfirmEntered.release();
      await releaseOldConfirm.promise;
    };
    const sent: Reference[] = [];
    const oldDispatcher = new OutboxDispatcher(store, {
      send: async (value) => {
        sent.push(value);
      },
    });
    const oldPass = oldDispatcher.dispatchOnce({ reference });
    await oldConfirmEntered.promise;
    const staleLease: OutboxLease = {
      reference,
      tenantId: 'test-tenant',
      owner: store.owner!,
      epoch: store.epoch.toString(),
      attempt: store.attempt,
    };

    store.now = store.leaseUntil;
    store.beforeConfirm = undefined;
    const replacementSendEntered = gate();
    const releaseReplacementSend = gate();
    const replacement = new OutboxDispatcher(store, {
      send: async (value) => {
        sent.push(value);
        replacementSendEntered.release();
        await releaseReplacementSend.promise;
      },
    });
    const recoveredPass = replacement.dispatchOnce({ reference });
    await replacementSendEntered.promise;
    expect(await store.defer(staleLease, { delayMs: 10, outcome: 'unknown' })).toBe(false);
    releaseReplacementSend.release();
    const recovered = await recoveredPass;
    expect(recovered.queued).toBe(1);
    expect(store.epoch).toBe(2n);

    releaseOldConfirm.release();
    const staleResult = await oldPass;
    expect(staleResult.stale).toBe(1);
    expect(sent).toEqual([reference, reference]);
    expect(store.confirmed).toBe(true);
    expect(
      (await new OutboxDispatcher(store, { send: async () => {} }).dispatchOnce()).claimed,
    ).toBe(0);
  });

  it('persists uncertain-send backoff across dispatcher replacement', async () => {
    const store = new StatefulOutbox();
    const firstSend: Reference[] = [];
    const first = new OutboxDispatcher(store, {
      send: async (value) => {
        firstSend.push(value);
        throw new QueueError('send', 'unknown', 'transport');
      },
    });
    const deferred = await first.dispatchOnce({ reference });
    expect(deferred.deferred).toBe(1);
    expect(store.nextAttemptAt).toBe(1_000);

    const retrySend: Reference[] = [];
    const replacement = new OutboxDispatcher(store, {
      send: async (value) => {
        retrySend.push(value);
      },
    });
    store.now = 999;
    expect((await replacement.dispatchOnce({ reference })).claimed).toBe(0);
    expect(retrySend).toEqual([]);

    store.now = store.nextAttemptAt;
    expect((await replacement.dispatchOnce({ reference })).queued).toBe(1);
    expect(firstSend).toEqual([reference]);
    expect(retrySend).toEqual([reference]);
    expect((await replacement.dispatchOnce({ reference })).claimed).toBe(0);
  });
});
