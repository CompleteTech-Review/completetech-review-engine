import { describe, expect, it } from 'vitest';
import { QueueError, type Reference } from '../src/protocol.js';
import { OutboxDispatcher, type OutboxLease, type OutboxStore } from '../src/outbox-dispatcher.js';

const confirmedReference: Reference = { version: 1, id: 'confirmed-sibling' };
const failedReference: Reference = { version: 1, id: 'failed-sibling' };
const heldReference: Reference = { version: 1, id: 'held-confirmation' };
const references = [confirmedReference, failedReference, heldReference];

type Row = {
  reference: Reference;
  owner: string | undefined;
  epoch: bigint;
  leaseUntil: number;
  nextAttemptAt: number;
  attempt: number;
  confirmed: boolean;
};

function gate() {
  let release!: () => void;
  let entered!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  return { promise, release, started, enter: entered };
}

class SharedFencedStore implements OutboxStore {
  now = 0;
  readonly rows = new Map<string, Row>(
    references.map((reference) => [
      reference.id,
      {
        reference,
        owner: undefined,
        epoch: 0n,
        leaseUntil: 0,
        nextAttemptAt: 0,
        attempt: 0,
        confirmed: false,
      },
    ]),
  );
  beforeHeldConfirm: (() => Promise<void>) | undefined;

  async claim({ owner, limit, leaseMs, reference }: Parameters<OutboxStore['claim']>[0]) {
    const eligible = [...this.rows.values()].filter(
      (row) =>
        (!reference || row.reference.id === reference.id) &&
        !row.confirmed &&
        this.now >= row.nextAttemptAt &&
        (!row.owner || this.now >= row.leaseUntil),
    );
    return eligible.slice(0, limit).map((row) => {
      row.owner = owner;
      row.epoch++;
      row.leaseUntil = this.now + leaseMs;
      row.attempt++;
      return {
        reference: row.reference,
        tenantId: 'test-tenant',
        owner,
        epoch: row.epoch.toString(),
        attempt: row.attempt,
      };
    });
  }

  async confirm(lease: OutboxLease): Promise<boolean> {
    if (lease.reference.id === heldReference.id) await this.beforeHeldConfirm?.();
    const row = this.rows.get(lease.reference.id)!;
    if (!this.isCurrent(row, lease)) return false;
    row.confirmed = true;
    row.owner = undefined;
    return true;
  }

  async defer(
    lease: OutboxLease,
    retry: { delayMs: number; outcome: 'failed' | 'unknown' },
  ): Promise<boolean> {
    void retry.outcome;
    const row = this.rows.get(lease.reference.id)!;
    if (!this.isCurrent(row, lease)) return false;
    row.nextAttemptAt = this.now + retry.delayMs;
    row.owner = undefined;
    return true;
  }

  private isCurrent(row: Row, lease: OutboxLease): boolean {
    return (
      !row.confirmed &&
      row.owner === lease.owner &&
      row.epoch.toString() === lease.epoch &&
      this.now < row.leaseUntil
    );
  }
}

describe('mixed outcome outbox pass across dispatcher replacement', () => {
  it('recovers each batch member independently and fences the late confirmation', async () => {
    const store = new SharedFencedStore();
    const oldConfirmEntered = gate();
    const releaseOldConfirm = gate();
    store.beforeHeldConfirm = async () => {
      oldConfirmEntered.enter();
      await releaseOldConfirm.promise;
    };
    const sends: Reference[] = [];
    const firstDispatcher = new OutboxDispatcher(
      store,
      {
        send: async (reference) => {
          sends.push(reference);
          if (reference.id === failedReference.id) {
            throw new QueueError('send', 'failed', 'service');
          }
        },
      },
      { batchSize: 3, concurrency: 3, leaseMs: 1_000, deadlineMs: 100, initialRetryMs: 3_000 },
    );

    const firstPass = firstDispatcher.dispatchOnce();
    await oldConfirmEntered.started;
    const oldLease: OutboxLease = {
      reference: heldReference,
      tenantId: 'test-tenant',
      owner: store.rows.get(heldReference.id)!.owner!,
      epoch: store.rows.get(heldReference.id)!.epoch.toString(),
      attempt: 1,
    };
    expect(store.rows.get(confirmedReference.id)).toMatchObject({ confirmed: true, attempt: 1 });
    expect(store.rows.get(failedReference.id)).toMatchObject({
      confirmed: false,
      attempt: 1,
      nextAttemptAt: 3_000,
    });

    store.now = 1_000;
    const replacementConfirmEntered = gate();
    const releaseReplacementConfirm = gate();
    store.beforeHeldConfirm = async () => {
      replacementConfirmEntered.enter();
      await releaseReplacementConfirm.promise;
    };
    const replacement = new OutboxDispatcher(
      store,
      { send: async (reference) => void sends.push(reference) },
      { batchSize: 3, concurrency: 3, leaseMs: 1_000, deadlineMs: 100, initialRetryMs: 3_000 },
    );
    const replacementPass = replacement.dispatchOnce();
    await replacementConfirmEntered.started;
    expect(store.rows.get(heldReference.id)).toMatchObject({ attempt: 2, epoch: 2n });
    expect(await store.defer(oldLease, { delayMs: 10, outcome: 'unknown' })).toBe(false);
    expect(store.rows.get(failedReference.id)?.attempt).toBe(1);
    expect(store.rows.get(confirmedReference.id)?.attempt).toBe(1);

    releaseReplacementConfirm.release();
    expect(await replacementPass).toEqual({
      claimed: 1,
      queued: 1,
      deferred: 0,
      stale: 0,
      recoverable: 0,
      unavailable: false,
    });
    store.beforeHeldConfirm = undefined;
    releaseOldConfirm.release();
    expect(await firstPass).toEqual({
      claimed: 3,
      queued: 1,
      deferred: 1,
      stale: 1,
      recoverable: 0,
      unavailable: false,
    });

    expect(store.rows.get(heldReference.id)).toMatchObject({ confirmed: true, attempt: 2 });
    expect(store.rows.get(failedReference.id)).toMatchObject({ attempt: 1, nextAttemptAt: 3_000 });
    expect(store.rows.get(confirmedReference.id)).toMatchObject({ confirmed: true, attempt: 1 });

    store.now = 2_999;
    expect(await replacement.dispatchOnce()).toMatchObject({ claimed: 0, queued: 0 });
    store.now = 3_000;
    const failedRetry = await replacement.dispatchOnce();
    expect(failedRetry).toEqual({
      claimed: 1,
      queued: 1,
      deferred: 0,
      stale: 0,
      recoverable: 0,
      unavailable: false,
    });
    expect(store.rows.get(failedReference.id)).toMatchObject({
      confirmed: true,
      attempt: 2,
      nextAttemptAt: 3_000,
    });
    expect(store.rows.get(confirmedReference.id)?.attempt).toBe(1);
    expect(sends).toHaveLength(5);
    expect(sends.filter((value) => value.id === confirmedReference.id)).toEqual([
      confirmedReference,
    ]);
    expect(sends.filter((value) => value.id === heldReference.id)).toEqual([
      heldReference,
      heldReference,
    ]);
    expect(sends.filter((value) => value.id === failedReference.id)).toEqual([
      failedReference,
      failedReference,
    ]);
    expect(await replacement.dispatchOnce()).toMatchObject({ claimed: 0 });
  });
});
