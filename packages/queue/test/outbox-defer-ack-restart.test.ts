import { describe, expect, it } from 'vitest';
import { QueueError, type Reference } from '../src/protocol.js';
import {
  OutboxDispatcher,
  type OutboxDispatchEvent,
  type OutboxDispatchResult,
  type OutboxLease,
  type OutboxStore,
} from '../src/outbox-dispatcher.js';

type RowState = {
  reference: Reference;
  tenantId: string;
  owner: string | undefined;
  epoch: bigint;
  leaseUntil: number;
  nextAttemptAt: number;
  confirmed: boolean;
  attempt: number;
};

type RecordedDefer = {
  reference: Reference;
  owner: string;
  epoch: string;
  attempt: number;
  delayMs: number;
  outcome: 'failed' | 'unknown';
  committed: boolean;
  at: number;
};

type RecordedConfirm = {
  reference: Reference;
  owner: string;
  epoch: string;
  attempt: number;
  accepted: boolean;
  at: number;
};

class ControlledOutboxStore implements OutboxStore {
  now = 0;
  readonly rows = new Map<string, RowState>();
  readonly defers: RecordedDefer[] = [];
  readonly confirms: RecordedConfirm[] = [];
  readonly lastClaimedLeases: OutboxLease[] = [];

  deferFault: ((lease: OutboxLease) => 'none' | 'before-commit' | 'after-commit') | undefined;

  constructor(references: Array<{ reference: Reference; tenantId: string }>) {
    for (const entry of references) {
      this.rows.set(entry.reference.id, {
        reference: { ...entry.reference },
        tenantId: entry.tenantId,
        owner: undefined,
        epoch: 0n,
        leaseUntil: 0,
        nextAttemptAt: 0,
        confirmed: false,
        attempt: 0,
      });
    }
  }

  row(reference: Reference): RowState {
    const found = this.rows.get(reference.id);
    if (!found) throw new Error(`Unknown reference ${reference.id}`);
    return found;
  }

  async claim({
    owner,
    limit,
    leaseMs,
    reference: requested,
  }: Parameters<OutboxStore['claim']>[0]): Promise<OutboxLease[]> {
    if (limit < 1) return [];
    const candidates = requested
      ? [this.rows.get(requested.id)].filter((r): r is RowState => r !== undefined)
      : [...this.rows.values()];

    const claimed: OutboxLease[] = [];
    for (const row of candidates) {
      if (claimed.length >= limit) break;
      if (row.confirmed || this.now < row.nextAttemptAt) continue;
      if (row.owner !== undefined && this.now < row.leaseUntil) continue;
      row.owner = owner;
      row.epoch += 1n;
      row.leaseUntil = this.now + leaseMs;
      row.attempt += 1;
      const lease: OutboxLease = {
        reference: { ...row.reference },
        tenantId: row.tenantId,
        owner,
        epoch: row.epoch.toString(),
        attempt: row.attempt,
      };
      this.lastClaimedLeases.push({ ...lease, reference: { ...lease.reference } });
      claimed.push(lease);
    }
    return claimed;
  }

  async confirm(lease: OutboxLease): Promise<boolean> {
    const row = this.rows.get(lease.reference.id);
    const accepted = row !== undefined && this.isCurrent(row, lease);
    this.confirms.push({
      reference: { ...lease.reference },
      owner: lease.owner,
      epoch: lease.epoch,
      attempt: lease.attempt,
      accepted,
      at: this.now,
    });
    if (!accepted || !row) return false;
    row.confirmed = true;
    row.owner = undefined;
    return true;
  }

  async defer(
    lease: OutboxLease,
    retry: { delayMs: number; outcome: 'failed' | 'unknown' },
  ): Promise<boolean> {
    const fault = this.deferFault?.(lease) ?? 'none';
    if (fault === 'before-commit') {
      this.defers.push({
        reference: { ...lease.reference },
        owner: lease.owner,
        epoch: lease.epoch,
        attempt: lease.attempt,
        delayMs: retry.delayMs,
        outcome: retry.outcome,
        committed: false,
        at: this.now,
      });
      throw new Error('simulated defer failure before commit');
    }

    const row = this.rows.get(lease.reference.id);
    if (!row || !this.isCurrent(row, lease)) return false;
    row.nextAttemptAt = this.now + retry.delayMs;
    row.owner = undefined;
    this.defers.push({
      reference: { ...lease.reference },
      owner: lease.owner,
      epoch: lease.epoch,
      attempt: lease.attempt,
      delayMs: retry.delayMs,
      outcome: retry.outcome,
      committed: true,
      at: this.now,
    });

    if (fault === 'after-commit') {
      throw new Error('simulated lost defer acknowledgement after commit');
    }
    return true;
  }

  private isCurrent(row: RowState, lease: OutboxLease): boolean {
    return (
      !row.confirmed &&
      row.owner === lease.owner &&
      row.epoch.toString() === lease.epoch &&
      this.now < row.leaseUntil
    );
  }
}

class OpaqueReferenceQueue {
  readonly sent: Reference[] = [];

  constructor(private readonly behavior: (reference: Reference) => Promise<void> | void) {}

  async send(reference: Reference): Promise<void> {
    expect(Object.keys(reference).sort()).toEqual(['id', 'version']);
    this.sent.push({ version: reference.version, id: reference.id });
    await this.behavior({ ...reference });
  }

  ids(): string[] {
    return this.sent.map((ref) => ref.id);
  }
}

const primaryRef: Reference = { version: 1, id: 'primary-ref' };
const siblingRef: Reference = { version: 1, id: 'sibling-ref' };

const dispatcherOptions = {
  batchSize: 4,
  concurrency: 2,
  leaseMs: 5_000,
  deadlineMs: 1_000,
  initialRetryMs: 10_000,
  maxRetryMs: 25_000,
};

function makeEmptyCounters(): OutboxDispatchResult {
  return {
    claimed: 0,
    queued: 0,
    deferred: 0,
    stale: 0,
    recoverable: 0,
    unavailable: false,
  };
}

describe('outbox defer acknowledgement loss across dispatcher restart', () => {
  it('honors the committed retry deadline after a lost defer ack while letting a sibling progress', async () => {
    const store = new ControlledOutboxStore([
      { reference: primaryRef, tenantId: 'tenant-a' },
      { reference: siblingRef, tenantId: 'tenant-b' },
    ]);
    const events: OutboxDispatchEvent[] = [];
    const queue = new OpaqueReferenceQueue((ref) => {
      if (ref.id === primaryRef.id) {
        throw new QueueError('send', 'unknown', 'transport');
      }
    });

    store.deferFault = (lease) => (lease.reference.id === primaryRef.id ? 'after-commit' : 'none');

    const firstDispatcher = new OutboxDispatcher(store, queue, {
      ...dispatcherOptions,
      onEvent: (event) => events.push(event),
    });

    const pass1 = await firstDispatcher.dispatchOnce({ reference: primaryRef });
    expect(pass1).toEqual({
      ...makeEmptyCounters(),
      claimed: 1,
      recoverable: 1,
    });
    expect(events.some((e) => e.phase === 'defer' && e.outcome === 'unavailable')).toBe(true);

    const firstLease = store.lastClaimedLeases[0]!;
    expect(firstLease.attempt).toBe(1);
    expect(firstLease.epoch).toBe('1');
    expect(store.row(primaryRef)).toMatchObject({
      owner: undefined,
      epoch: 1n,
      attempt: 1,
      leaseUntil: 5_000,
      nextAttemptAt: 10_000,
      confirmed: false,
    });
    expect(store.defers).toHaveLength(1);
    expect(store.defers[0]).toMatchObject({
      reference: primaryRef,
      owner: firstLease.owner,
      epoch: '1',
      attempt: 1,
      delayMs: 10_000,
      outcome: 'unknown',
      committed: true,
    });

    // Restart against retained store state.
    store.deferFault = undefined;
    const restartedQueue = new OpaqueReferenceQueue(() => {});
    const restarted = new OutboxDispatcher(store, restartedQueue, dispatcherOptions);

    // At the original lease expiry (5_000), primary is still held back by the committed retry deadline (10_000).
    // Sibling reference progresses independently in the same pass.
    store.now = 5_000;
    const siblingPass = await restarted.dispatchOnce();
    expect(siblingPass).toEqual({
      ...makeEmptyCounters(),
      claimed: 1,
      queued: 1,
    });
    expect(restartedQueue.ids()).toEqual([siblingRef.id]);
    expect(store.row(siblingRef).confirmed).toBe(true);
    expect(store.row(primaryRef).confirmed).toBe(false);

    // Just before the committed retry deadline, primary is still not claimable.
    store.now = 9_999;
    const tooEarlyPass = await restarted.dispatchOnce({ reference: primaryRef });
    expect(tooEarlyPass).toEqual(makeEmptyCounters());
    expect(restartedQueue.ids()).toEqual([siblingRef.id]);

    // At the retry deadline, restarted dispatcher reclaims primary with attempt 2 and a new owner/epoch.
    store.now = 10_000;
    const retryPass = await restarted.dispatchOnce({ reference: primaryRef });
    expect(retryPass).toEqual({
      ...makeEmptyCounters(),
      claimed: 1,
      queued: 1,
    });

    const retryLease = store.lastClaimedLeases[store.lastClaimedLeases.length - 1]!;
    expect(retryLease.reference).toEqual(primaryRef);
    expect(retryLease.attempt).toBe(2);
    expect(retryLease.epoch).toBe('2');
    expect(retryLease.owner).not.toBe(firstLease.owner);

    // Final confirmation matches the current owner and epoch; the stale lease is fenced.
    expect(store.confirms.at(-1)).toMatchObject({
      reference: primaryRef,
      owner: retryLease.owner,
      epoch: '2',
      attempt: 2,
      accepted: true,
    });
    expect(await store.confirm(firstLease)).toBe(false);
    expect(await store.defer(firstLease, { delayMs: 1_000, outcome: 'unknown' })).toBe(false);
    expect(store.row(primaryRef).confirmed).toBe(true);
    expect(store.row(primaryRef).owner).toBeUndefined();

    // Primary was sent more than once across passes (at-least-once, not exactly-once).
    const allPrimarySends = [...queue.sent, ...restartedQueue.sent].filter(
      (r) => r.id === primaryRef.id,
    );
    expect(allPrimarySends).toEqual([primaryRef, primaryRef]);

    // No work remains.
    expect(await restarted.dispatchOnce()).toEqual(makeEmptyCounters());
  });

  it('recovers an uncommitted defer on lease expiry rather than waiting for the retry deadline', async () => {
    const store = new ControlledOutboxStore([
      { reference: primaryRef, tenantId: 'tenant-a' },
      { reference: siblingRef, tenantId: 'tenant-b' },
    ]);
    const events: OutboxDispatchEvent[] = [];
    const queue = new OpaqueReferenceQueue((ref) => {
      if (ref.id === primaryRef.id) {
        throw new QueueError('send', 'failed', 'service');
      }
    });

    store.deferFault = (lease) => (lease.reference.id === primaryRef.id ? 'before-commit' : 'none');

    const firstDispatcher = new OutboxDispatcher(store, queue, {
      ...dispatcherOptions,
      onEvent: (event) => events.push(event),
    });

    // Pass counters match the lost-ack case because the dispatcher cannot distinguish them.
    const pass1 = await firstDispatcher.dispatchOnce({ reference: primaryRef });
    expect(pass1).toEqual({
      ...makeEmptyCounters(),
      claimed: 1,
      recoverable: 1,
    });
    expect(events.some((e) => e.phase === 'defer' && e.outcome === 'unavailable')).toBe(true);

    const firstLease = store.lastClaimedLeases[0]!;
    expect(store.row(primaryRef)).toMatchObject({
      owner: firstLease.owner,
      epoch: 1n,
      attempt: 1,
      leaseUntil: 5_000,
      nextAttemptAt: 0,
      confirmed: false,
    });
    expect(store.defers[0]).toMatchObject({
      reference: primaryRef,
      owner: firstLease.owner,
      epoch: '1',
      attempt: 1,
      delayMs: 10_000,
      outcome: 'failed',
      committed: false,
    });

    // Restart against retained state.
    store.deferFault = undefined;
    const restartedQueue = new OpaqueReferenceQueue(() => {});
    const restarted = new OutboxDispatcher(store, restartedQueue, dispatcherOptions);

    // Before lease expiry, primary stays leased to the crashed dispatcher while sibling progresses.
    store.now = 4_999;
    const beforeExpiryPass = await restarted.dispatchOnce();
    expect(beforeExpiryPass).toEqual({
      ...makeEmptyCounters(),
      claimed: 1,
      queued: 1,
    });
    expect(restartedQueue.ids()).toEqual([siblingRef.id]);
    expect(store.row(siblingRef).confirmed).toBe(true);
    expect(store.row(primaryRef).confirmed).toBe(false);

    // At lease expiry (5_000, earlier than initialRetryMs=10_000), primary recovers immediately.
    store.now = 5_000;
    const recoveryPass = await restarted.dispatchOnce({ reference: primaryRef });
    expect(recoveryPass).toEqual({
      ...makeEmptyCounters(),
      claimed: 1,
      queued: 1,
    });

    const recoveryLease = store.lastClaimedLeases[store.lastClaimedLeases.length - 1]!;
    expect(recoveryLease.attempt).toBe(2);
    expect(recoveryLease.epoch).toBe('2');
    expect(recoveryLease.owner).not.toBe(firstLease.owner);
    expect(store.confirms.at(-1)).toMatchObject({
      reference: primaryRef,
      owner: recoveryLease.owner,
      epoch: '2',
      attempt: 2,
      accepted: true,
    });
    expect(await store.confirm(firstLease)).toBe(false);
    expect(store.row(primaryRef).confirmed).toBe(true);

    // Primary was sent twice across passes.
    const allPrimarySends = [...queue.sent, ...restartedQueue.sent].filter(
      (r) => r.id === primaryRef.id,
    );
    expect(allPrimarySends).toEqual([primaryRef, primaryRef]);
    expect(await restarted.dispatchOnce()).toEqual(makeEmptyCounters());
  });

  it('caps retry delay across attempts and still honors the capped deadline after a lost defer ack', async () => {
    const store = new ControlledOutboxStore([{ reference: primaryRef, tenantId: 'tenant-a' }]);
    let remainingFailures = 3;
    const queue = new OpaqueReferenceQueue(() => {
      if (remainingFailures > 0) {
        remainingFailures -= 1;
        throw new QueueError('send', 'unknown', 'timeout');
      }
    });

    // Lose the ack on attempt 3 when the delay hits maxRetryMs (25_000).
    store.deferFault = (lease) => (lease.attempt === 3 ? 'after-commit' : 'none');

    const dispatcher = new OutboxDispatcher(store, queue, dispatcherOptions);

    // Attempt 1: delay = 10_000 (10_000 * 2^0)
    expect(await dispatcher.dispatchOnce({ reference: primaryRef })).toEqual({
      ...makeEmptyCounters(),
      claimed: 1,
      deferred: 1,
    });
    expect(store.defers[0]).toMatchObject({ attempt: 1, delayMs: 10_000, committed: true });
    expect(store.row(primaryRef).nextAttemptAt).toBe(10_000);

    // Attempt 2: delay = 20_000 (10_000 * 2^1)
    store.now = 10_000;
    expect(await dispatcher.dispatchOnce({ reference: primaryRef })).toEqual({
      ...makeEmptyCounters(),
      claimed: 1,
      deferred: 1,
    });
    expect(store.defers[1]).toMatchObject({ attempt: 2, delayMs: 20_000, committed: true });
    expect(store.row(primaryRef).nextAttemptAt).toBe(30_000);

    // Attempt 3: raw delay would be 40_000, capped at maxRetryMs = 25_000; ack is lost after commit.
    store.now = 30_000;
    expect(await dispatcher.dispatchOnce({ reference: primaryRef })).toEqual({
      ...makeEmptyCounters(),
      claimed: 1,
      recoverable: 1,
    });
    expect(store.defers[2]).toMatchObject({ attempt: 3, delayMs: 25_000, committed: true });
    expect(store.row(primaryRef).nextAttemptAt).toBe(55_000);

    const thirdLease = store.lastClaimedLeases[2]!;
    // Restart against retained state.
    store.deferFault = undefined;
    const restarted = new OutboxDispatcher(store, queue, dispatcherOptions);

    // Lease expired at 35_000, but committed capped deadline is 55_000.
    store.now = 54_999;
    expect(await restarted.dispatchOnce({ reference: primaryRef })).toEqual(makeEmptyCounters());

    store.now = 55_000;
    expect(await restarted.dispatchOnce({ reference: primaryRef })).toEqual({
      ...makeEmptyCounters(),
      claimed: 1,
      queued: 1,
    });

    const fourthLease = store.lastClaimedLeases[3]!;
    expect(fourthLease.attempt).toBe(4);
    expect(fourthLease.epoch).toBe('4');
    expect(fourthLease.owner).not.toBe(thirdLease.owner);
    expect(store.confirms.at(-1)).toMatchObject({
      reference: primaryRef,
      owner: fourthLease.owner,
      epoch: '4',
      attempt: 4,
      accepted: true,
    });
    expect(await store.confirm(thirdLease)).toBe(false);
    expect(store.row(primaryRef).confirmed).toBe(true);
    expect(queue.sent).toEqual([primaryRef, primaryRef, primaryRef, primaryRef]);
    expect(await restarted.dispatchOnce()).toEqual(makeEmptyCounters());
  });
});
