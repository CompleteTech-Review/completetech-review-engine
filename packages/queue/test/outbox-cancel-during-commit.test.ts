import { describe, expect, it } from 'vitest';
import {
  OutboxDispatcher,
  type OutboxDispatchEvent,
  type OutboxDispatchResult,
  type OutboxLease,
  type OutboxStore,
} from '../src/outbox-dispatcher.js';
import type { Reference } from '../src/protocol.js';

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

type RowState = {
  reference: Reference;
  tenantId: string;
  owner: string | undefined;
  epoch: bigint;
  leaseUntil: number;
  confirmed: boolean;
  attempt: number;
};

type ConfirmRecord = {
  reference: Reference;
  owner: string;
  epoch: string;
  attempt: number;
  committed: boolean;
  accepted: boolean;
  at: number;
};

type ConfirmHook = (context: {
  lease: OutboxLease;
  signal: AbortSignal | undefined;
  commit: () => boolean;
}) => Promise<boolean>;

class PersistentInMemoryOutboxStore implements OutboxStore {
  now = 0;
  readonly rows = new Map<string, RowState>();
  readonly claimedLeases: OutboxLease[] = [];
  readonly confirms: ConfirmRecord[] = [];
  confirmHook: ConfirmHook | undefined;

  constructor(entries: Array<{ reference: Reference; tenantId: string }>) {
    for (const entry of entries) {
      this.rows.set(entry.reference.id, {
        reference: { ...entry.reference },
        tenantId: entry.tenantId,
        owner: undefined,
        epoch: 0n,
        leaseUntil: 0,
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
      ? [this.rows.get(requested.id)].filter((row): row is RowState => row !== undefined)
      : [...this.rows.values()];

    const claimed: OutboxLease[] = [];
    for (const row of candidates) {
      if (claimed.length >= limit) break;
      if (row.confirmed) continue;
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
      this.claimedLeases.push({ ...lease, reference: { ...lease.reference } });
      claimed.push(lease);
    }
    return claimed;
  }

  async confirm(lease: OutboxLease, signal?: AbortSignal): Promise<boolean> {
    const commit = () => {
      const row = this.rows.get(lease.reference.id);
      const accepted = row !== undefined && this.isCurrent(row, lease);
      if (accepted && row) {
        row.confirmed = true;
        row.owner = undefined;
      }
      this.confirms.push({
        reference: { ...lease.reference },
        owner: lease.owner,
        epoch: lease.epoch,
        attempt: lease.attempt,
        committed: accepted,
        accepted,
        at: this.now,
      });
      return accepted;
    };

    if (this.confirmHook) {
      return this.confirmHook({ lease, signal, commit });
    }
    return commit();
  }

  async defer(lease: OutboxLease): Promise<boolean> {
    const row = this.rows.get(lease.reference.id);
    return row !== undefined && this.isCurrent(row, lease);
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

class RecordingQueue {
  readonly sent: Reference[] = [];

  async send(reference: Reference): Promise<void> {
    expect(Object.keys(reference).sort()).toEqual(['id', 'version']);
    this.sent.push({ version: reference.version, id: reference.id });
  }
}

function emptyResult(): OutboxDispatchResult {
  return {
    claimed: 0,
    queued: 0,
    deferred: 0,
    stale: 0,
    recoverable: 0,
    unavailable: false,
  };
}

function phases(events: OutboxDispatchEvent[]) {
  return events.map(({ durationMs, ...rest }) => {
    expect(durationMs).toBeGreaterThanOrEqual(0);
    return rest;
  });
}

const primaryRef: Reference = { version: 1, id: 'primary-ref' };
const siblingRef: Reference = { version: 1, id: 'sibling-ref' };

const options = {
  batchSize: 4,
  concurrency: 1,
  leaseMs: 5_000,
  deadlineMs: 2_000,
};

describe('outbox cancellation during confirmation commit', () => {
  it('fences a late pre-commit confirmation after lease expiry and takeover while releasing the worker slot', async () => {
    const store = new PersistentInMemoryOutboxStore([
      { reference: primaryRef, tenantId: 'tenant-a' },
      { reference: siblingRef, tenantId: 'tenant-b' },
    ]);
    const queue = new RecordingQueue();
    const firstEvents: OutboxDispatchEvent[] = [];
    const secondEvents: OutboxDispatchEvent[] = [];

    const confirmEntered = gate();
    const confirmRelease = gate();
    store.confirmHook = async ({ lease, commit }) => {
      if (lease.epoch === '1' && lease.reference.id === primaryRef.id) {
        confirmEntered.release();
        await confirmRelease.promise;
      }
      return commit();
    };

    const first = new OutboxDispatcher(store, queue, {
      ...options,
      onEvent: (event) => firstEvents.push(event),
    });
    const controller = new AbortController();
    const firstPass = first.dispatchOnce({ signal: controller.signal });

    await confirmEntered.promise;
    // Sibling is still waiting to send; only primary has been sent.
    expect(queue.sent).toEqual([primaryRef]);
    // Worker slot on the first dispatcher stays reserved while confirmation is in flight.
    expect(await first.dispatchOnce()).toEqual({
      ...emptyResult(),
      unavailable: true,
    });

    controller.abort();

    // Before lease expiry, neither reference is due for reclaim.
    const second = new OutboxDispatcher(store, queue, {
      ...options,
      onEvent: (event) => secondEvents.push(event),
    });
    store.now = 4_999;
    expect(await second.dispatchOnce()).toEqual(emptyResult());

    // After lease expiry, the restarted dispatcher reclaims both unconfirmed references.
    store.now = 5_000;
    expect(await second.dispatchOnce()).toEqual({
      ...emptyResult(),
      claimed: 2,
      queued: 2,
    });

    const firstPrimaryLease = store.claimedLeases[0]!;
    const secondPrimaryLease = store.claimedLeases[2]!;
    const secondSiblingLease = store.claimedLeases[3]!;
    expect(secondPrimaryLease.attempt).toBe(2);
    expect(secondPrimaryLease.epoch).toBe('2');
    expect(secondPrimaryLease.owner).not.toBe(firstPrimaryLease.owner);
    expect(secondSiblingLease.attempt).toBe(2);
    expect(secondSiblingLease.epoch).toBe('2');

    // Now the stale pre-commit confirmation from the first dispatcher resolves.
    confirmRelease.release();
    expect(await firstPass).toEqual({
      ...emptyResult(),
      claimed: 2,
      stale: 1,
      recoverable: 1,
    });

    expect(phases(firstEvents)).toEqual([
      { phase: 'claim', outcome: 'ok' },
      { phase: 'send', outcome: 'ok' },
      { phase: 'confirm', outcome: 'stale' },
    ]);
    expect(phases(secondEvents)).toEqual([
      { phase: 'claim', outcome: 'ok' },
      { phase: 'claim', outcome: 'ok' },
      { phase: 'send', outcome: 'ok' },
      { phase: 'confirm', outcome: 'ok' },
      { phase: 'send', outcome: 'ok' },
      { phase: 'confirm', outcome: 'ok' },
    ]);

    // First dispatcher's worker slot is released after old work settles.
    expect(await first.dispatchOnce()).toEqual(emptyResult());

    // Primary reference is preserved across duplicate sends; sibling is sent once.
    expect(queue.sent).toEqual([primaryRef, primaryRef, siblingRef]);
    expect(store.row(primaryRef)).toMatchObject({
      confirmed: true,
      owner: undefined,
      epoch: 2n,
      attempt: 2,
    });
    expect(store.row(siblingRef)).toMatchObject({
      confirmed: true,
      owner: undefined,
      epoch: 2n,
      attempt: 2,
    });
    expect(store.confirms.at(-1)).toMatchObject({
      reference: primaryRef,
      owner: firstPrimaryLease.owner,
      epoch: '1',
      committed: false,
      accepted: false,
    });
    expect(await store.confirm(firstPrimaryLease)).toBe(false);
    expect(await store.defer(firstPrimaryLease)).toBe(false);
  });

  it('reclaims only the unconfirmed sibling after an acknowledgement is lost just after commit', async () => {
    const store = new PersistentInMemoryOutboxStore([
      { reference: primaryRef, tenantId: 'tenant-a' },
      { reference: siblingRef, tenantId: 'tenant-b' },
    ]);
    const queue = new RecordingQueue();
    const firstEvents: OutboxDispatchEvent[] = [];
    const secondEvents: OutboxDispatchEvent[] = [];

    const ackEntered = gate();
    const ackRelease = gate();
    store.confirmHook = async ({ lease, commit }) => {
      const committed = commit();
      if (lease.epoch === '1' && lease.reference.id === primaryRef.id) {
        ackEntered.release();
        await ackRelease.promise;
        throw new Error('simulated lost confirmation acknowledgement');
      }
      return committed;
    };

    const first = new OutboxDispatcher(store, queue, {
      ...options,
      onEvent: (event) => firstEvents.push(event),
    });
    const controller = new AbortController();
    const firstPass = first.dispatchOnce({ signal: controller.signal });

    await ackEntered.promise;
    // Commit already succeeded in the store, while the sibling has not been sent yet.
    expect(store.row(primaryRef)).toMatchObject({
      confirmed: true,
      owner: undefined,
      epoch: 1n,
      attempt: 1,
    });
    expect(store.row(siblingRef).confirmed).toBe(false);
    expect(queue.sent).toEqual([primaryRef]);
    expect(await first.dispatchOnce()).toEqual({
      ...emptyResult(),
      unavailable: true,
    });

    controller.abort();
    ackRelease.release();

    expect(await firstPass).toEqual({
      ...emptyResult(),
      claimed: 2,
      recoverable: 2,
    });
    expect(phases(firstEvents)).toEqual([
      { phase: 'claim', outcome: 'ok' },
      { phase: 'send', outcome: 'ok' },
      { phase: 'confirm', outcome: 'unavailable', reason: 'store' },
    ]);
    // Worker slot is released once the first pass resolves.
    expect(await first.dispatchOnce()).toEqual(emptyResult());

    store.confirmHook = undefined;
    const second = new OutboxDispatcher(store, queue, {
      ...options,
      onEvent: (event) => secondEvents.push(event),
    });

    // Before lease expiry, the unconfirmed sibling stays leased.
    store.now = 4_999;
    expect(await second.dispatchOnce()).toEqual(emptyResult());

    // After lease expiry, only the unconfirmed sibling is reclaimed; primary stays confirmed.
    store.now = 5_000;
    expect(await second.dispatchOnce()).toEqual({
      ...emptyResult(),
      claimed: 1,
      queued: 1,
    });

    const firstPrimaryLease = store.claimedLeases[0]!;
    const firstSiblingLease = store.claimedLeases[1]!;
    const secondSiblingLease = store.claimedLeases[2]!;
    expect(secondSiblingLease.reference).toEqual(siblingRef);
    expect(secondSiblingLease.attempt).toBe(2);
    expect(secondSiblingLease.epoch).toBe('2');
    expect(secondSiblingLease.owner).not.toBe(firstSiblingLease.owner);

    expect(phases(secondEvents)).toEqual([
      { phase: 'claim', outcome: 'ok' },
      { phase: 'claim', outcome: 'ok' },
      { phase: 'send', outcome: 'ok' },
      { phase: 'confirm', outcome: 'ok' },
    ]);

    expect(queue.sent).toEqual([primaryRef, siblingRef]);
    expect(await store.confirm(firstPrimaryLease)).toBe(false);
    expect(await store.confirm(firstSiblingLease)).toBe(false);
    expect(await store.defer(firstSiblingLease)).toBe(false);
    expect(store.row(primaryRef)).toMatchObject({ confirmed: true, epoch: 1n, attempt: 1 });
    expect(store.row(siblingRef)).toMatchObject({ confirmed: true, epoch: 2n, attempt: 2 });
    expect(await second.dispatchOnce()).toEqual(emptyResult());
  });

  it('aborts just before commit without mutating the store and fences the stale lease after restart', async () => {
    const store = new PersistentInMemoryOutboxStore([
      { reference: primaryRef, tenantId: 'tenant-a' },
      { reference: siblingRef, tenantId: 'tenant-b' },
    ]);
    const queue = new RecordingQueue();
    const firstEvents: OutboxDispatchEvent[] = [];

    const confirmEntered = gate();
    const confirmRelease = gate();
    store.confirmHook = async ({ lease, signal, commit }) => {
      if (lease.epoch === '1' && lease.reference.id === primaryRef.id) {
        confirmEntered.release();
        await confirmRelease.promise;
        if (signal?.aborted) {
          throw new Error('confirmation aborted before commit');
        }
      }
      return commit();
    };

    const first = new OutboxDispatcher(store, queue, {
      ...options,
      onEvent: (event) => firstEvents.push(event),
    });
    const controller = new AbortController();
    const firstPass = first.dispatchOnce({ signal: controller.signal });

    await confirmEntered.promise;
    expect(queue.sent).toEqual([primaryRef]);
    controller.abort();
    confirmRelease.release();

    expect(await firstPass).toEqual({
      ...emptyResult(),
      claimed: 2,
      recoverable: 2,
    });
    expect(phases(firstEvents)).toEqual([
      { phase: 'claim', outcome: 'ok' },
      { phase: 'send', outcome: 'ok' },
      { phase: 'confirm', outcome: 'unavailable', reason: 'store' },
    ]);
    expect(store.row(primaryRef).confirmed).toBe(false);
    expect(store.row(siblingRef).confirmed).toBe(false);

    // Slot is released on the first dispatcher.
    expect(await first.dispatchOnce()).toEqual(emptyResult());

    const second = new OutboxDispatcher(store, queue, options);
    store.now = 5_000;
    expect(await second.dispatchOnce()).toEqual({
      ...emptyResult(),
      claimed: 2,
      queued: 2,
    });

    const firstPrimaryLease = store.claimedLeases[0]!;
    expect(await store.confirm(firstPrimaryLease)).toBe(false);
    expect(await store.defer(firstPrimaryLease)).toBe(false);
    expect(queue.sent).toEqual([primaryRef, primaryRef, siblingRef]);
    expect(store.row(primaryRef).confirmed).toBe(true);
    expect(store.row(siblingRef).confirmed).toBe(true);
  });
});
