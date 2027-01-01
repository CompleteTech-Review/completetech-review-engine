import { describe, expect, it } from 'vitest';
import { QueueError, type Reference } from '../src/protocol.js';
import {
  OutboxDispatcher,
  type OutboxDispatchEvent,
  type OutboxDispatchResult,
  type OutboxLease,
  type OutboxStore,
} from '../src/outbox-dispatcher.js';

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
  accepted: boolean;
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

class StatefulFencedOutbox implements OutboxStore {
  now = 0;
  readonly rows = new Map<string, RowState>();
  readonly defers: RecordedDefer[] = [];
  readonly confirms: RecordedConfirm[] = [];
  readonly claimedLeases: OutboxLease[] = [];
  beforeDefer:
    | ((
        lease: OutboxLease,
        retry: { delayMs: number; outcome: 'failed' | 'unknown' },
      ) => Promise<void>)
    | undefined;

  constructor(entries: Array<{ reference: Reference; tenantId: string }>) {
    for (const entry of entries) {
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
      ? [this.rows.get(requested.id)].filter(
          (row): row is RowState =>
            row !== undefined && row.reference.version === requested.version,
        )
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
      this.claimedLeases.push({ ...lease, reference: { ...lease.reference } });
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
    await this.beforeDefer?.(lease, retry);
    const row = this.rows.get(lease.reference.id);
    const accepted = row !== undefined && this.isCurrent(row, lease);
    this.defers.push({
      reference: { ...lease.reference },
      owner: lease.owner,
      epoch: lease.epoch,
      attempt: lease.attempt,
      delayMs: retry.delayMs,
      outcome: retry.outcome,
      accepted,
      at: this.now,
    });
    if (!accepted || !row) return false;
    row.nextAttemptAt = this.now + retry.delayMs;
    row.owner = undefined;
    return true;
  }

  private isCurrent(row: RowState, lease: OutboxLease): boolean {
    return (
      !row.confirmed &&
      row.reference.version === lease.reference.version &&
      row.reference.id === lease.reference.id &&
      row.owner === lease.owner &&
      row.epoch.toString() === lease.epoch &&
      this.now < row.leaseUntil
    );
  }
}

const dispatcherOptions = {
  batchSize: 4,
  concurrency: 2,
  leaseMs: 5_000,
  deadlineMs: 4_000,
  initialRetryMs: 10_000,
  maxRetryMs: 25_000,
};

function expectedResult(overrides: Partial<OutboxDispatchResult>): OutboxDispatchResult {
  return {
    claimed: 0,
    queued: 0,
    deferred: 0,
    stale: 0,
    recoverable: 0,
    unavailable: false,
    ...overrides,
  };
}

describe('outbox late defer fencing', () => {
  it.each([
    {
      label: 'uncertain send failure',
      outcome: 'unknown' as const,
      reason: 'transport' as const,
    },
    {
      label: 'definite send failure',
      outcome: 'failed' as const,
      reason: 'service' as const,
    },
  ])(
    'fences a late defer after replacement confirmation ($label) while a healthy sibling progresses',
    async ({ outcome, reason }) => {
      const primaryRef: Reference = { version: 1, id: `late-defer-confirm-primary-${outcome}` };
      const siblingRef: Reference = { version: 1, id: `late-defer-confirm-sibling-${outcome}` };
      const store = new StatefulFencedOutbox([
        { reference: primaryRef, tenantId: 'tenant-alpha' },
        { reference: siblingRef, tenantId: 'tenant-beta' },
      ]);

      const oldDeferEntered = gate();
      const releaseOldDefer = gate();
      store.beforeDefer = async (lease) => {
        if (lease.reference.id === primaryRef.id && lease.epoch === '1') {
          oldDeferEntered.release();
          await releaseOldDefer.promise;
        }
      };

      const oldEvents: Array<Readonly<OutboxDispatchEvent>> = [];
      const sent: Reference[] = [];
      const oldDispatcher = new OutboxDispatcher(
        store,
        {
          send: async (value) => {
            sent.push(value);
            throw new QueueError('send', outcome, reason);
          },
        },
        { ...dispatcherOptions, onEvent: (event) => oldEvents.push(event) },
      );

      const oldPass = oldDispatcher.dispatchOnce({ reference: primaryRef });
      await oldDeferEntered.promise;

      const staleLease: OutboxLease = {
        ...store.claimedLeases[0]!,
        reference: { ...primaryRef },
      };
      expect(staleLease.epoch).toBe('1');
      expect(staleLease.attempt).toBe(1);

      // Advance through lease expiry and clear the barrier for the replacement.
      store.now = store.row(primaryRef).leaseUntil;
      store.beforeDefer = undefined;

      const replacementEvents: Array<Readonly<OutboxDispatchEvent>> = [];
      const replacement = new OutboxDispatcher(
        store,
        {
          send: async (value) => {
            sent.push(value);
          },
        },
        { ...dispatcherOptions, onEvent: (event) => replacementEvents.push(event) },
      );

      const siblingResult = await replacement.dispatchOnce({ reference: siblingRef });
      expect(siblingResult).toEqual(expectedResult({ claimed: 1, queued: 1 }));
      expect(store.row(siblingRef).confirmed).toBe(true);
      expect(store.row(siblingRef).owner).toBeUndefined();
      expect(store.row(siblingRef).epoch).toBe(1n);

      const replacementResult = await replacement.dispatchOnce({ reference: primaryRef });
      expect(replacementResult).toEqual(expectedResult({ claimed: 1, queued: 1 }));
      expect(store.row(primaryRef).confirmed).toBe(true);
      expect(store.row(primaryRef).owner).toBeUndefined();
      expect(store.row(primaryRef).epoch).toBe(2n);
      expect(store.row(primaryRef).nextAttemptAt).toBe(0);
      expect(store.claimedLeases[1]!.owner).not.toBe(staleLease.owner);

      // Release the old dispatcher's delayed defer after the replacement has confirmed.
      releaseOldDefer.release();
      const oldResult = await oldPass;
      expect(oldResult).toEqual(expectedResult({ claimed: 1, stale: 1 }));

      expect(
        oldEvents.map(({ phase, outcome: evOutcome, reason: evReason }) => ({
          phase,
          outcome: evOutcome,
          ...(evReason === undefined ? {} : { reason: evReason }),
        })),
      ).toEqual([
        { phase: 'claim', outcome: 'ok' },
        { phase: 'send', outcome, reason },
        { phase: 'defer', outcome: 'stale' },
      ]);
      expect(replacementEvents.some((e) => e.phase === 'confirm' && e.outcome === 'ok')).toBe(true);

      // Rejected stale defer must leave persisted ownership, epoch, confirmation, and due time intact.
      expect(store.defers).toEqual([
        {
          reference: primaryRef,
          owner: staleLease.owner,
          epoch: '1',
          attempt: 1,
          delayMs: 10_000,
          outcome,
          accepted: false,
          at: 5_000,
        },
      ]);
      expect(store.row(primaryRef).confirmed).toBe(true);
      expect(store.row(primaryRef).owner).toBeUndefined();
      expect(store.row(primaryRef).epoch).toBe(2n);
      expect(store.row(primaryRef).nextAttemptAt).toBe(0);

      // A restarted dispatcher against the same store finds no remaining work.
      const restarted = new OutboxDispatcher(
        store,
        {
          send: async (value) => {
            sent.push(value);
          },
        },
        dispatcherOptions,
      );
      expect(await restarted.dispatchOnce()).toEqual(expectedResult({}));
      expect(sent).toEqual([primaryRef, siblingRef, primaryRef]);
    },
  );

  it.each([
    {
      label: 'uncertain then definite failure',
      firstOutcome: 'unknown' as const,
      firstReason: 'transport' as const,
      secondOutcome: 'failed' as const,
      secondReason: 'service' as const,
    },
    {
      label: 'definite then uncertain failure',
      firstOutcome: 'failed' as const,
      firstReason: 'service' as const,
      secondOutcome: 'unknown' as const,
      secondReason: 'transport' as const,
    },
  ])(
    'preserves replacement retry deadline when late defer arrives ($label) across restart',
    async ({ firstOutcome, firstReason, secondOutcome, secondReason }) => {
      const primaryRef: Reference = {
        version: 1,
        id: `late-defer-retry-primary-${firstOutcome}-${secondOutcome}`,
      };
      const siblingRef: Reference = {
        version: 1,
        id: `late-defer-retry-sibling-${firstOutcome}-${secondOutcome}`,
      };
      const store = new StatefulFencedOutbox([
        { reference: primaryRef, tenantId: 'tenant-alpha' },
        { reference: siblingRef, tenantId: 'tenant-beta' },
      ]);

      const oldDeferEntered = gate();
      const releaseOldDefer = gate();
      store.beforeDefer = async (lease) => {
        if (lease.reference.id === primaryRef.id && lease.epoch === '1') {
          oldDeferEntered.release();
          await releaseOldDefer.promise;
        }
      };

      const oldEvents: Array<Readonly<OutboxDispatchEvent>> = [];
      const sent: Reference[] = [];
      const oldDispatcher = new OutboxDispatcher(
        store,
        {
          send: async (value) => {
            sent.push(value);
            throw new QueueError('send', firstOutcome, firstReason);
          },
        },
        { ...dispatcherOptions, onEvent: (event) => oldEvents.push(event) },
      );

      const oldPass = oldDispatcher.dispatchOnce({ reference: primaryRef });
      await oldDeferEntered.promise;

      const staleLease: OutboxLease = {
        ...store.claimedLeases[0]!,
        reference: { ...primaryRef },
      };

      // Advance clock through lease expiry; old defer (delayMs = 10_000) is still blocked.
      store.now = store.row(primaryRef).leaseUntil;
      store.beforeDefer = undefined;

      const replacementEvents: Array<Readonly<OutboxDispatchEvent>> = [];
      const replacement = new OutboxDispatcher(
        store,
        {
          send: async (value) => {
            sent.push(value);
            if (value.id === primaryRef.id) {
              throw new QueueError('send', secondOutcome, secondReason);
            }
          },
        },
        { ...dispatcherOptions, onEvent: (event) => replacementEvents.push(event) },
      );

      // Healthy sibling succeeds while the primary reference is being retried.
      const siblingResult = await replacement.dispatchOnce({ reference: siblingRef });
      expect(siblingResult).toEqual(expectedResult({ claimed: 1, queued: 1 }));
      expect(store.row(siblingRef).confirmed).toBe(true);

      // Replacement acquires primary (attempt 2, epoch 2) and commits a later retry deadline (5_000 + 20_000 = 25_000).
      const replacementResult = await replacement.dispatchOnce({ reference: primaryRef });
      expect(replacementResult).toEqual(expectedResult({ claimed: 1, deferred: 1 }));
      expect(store.row(primaryRef).owner).toBeUndefined();
      expect(store.row(primaryRef).epoch).toBe(2n);
      expect(store.row(primaryRef).attempt).toBe(2);
      expect(store.row(primaryRef).nextAttemptAt).toBe(25_000);
      expect(store.row(primaryRef).confirmed).toBe(false);

      // Release the old defer after the replacement's later retry deadline is committed.
      releaseOldDefer.release();
      const oldResult = await oldPass;
      expect(oldResult).toEqual(expectedResult({ claimed: 1, stale: 1 }));

      expect(
        oldEvents.map(({ phase, outcome: evOutcome, reason: evReason }) => ({
          phase,
          outcome: evOutcome,
          ...(evReason === undefined ? {} : { reason: evReason }),
        })),
      ).toEqual([
        { phase: 'claim', outcome: 'ok' },
        { phase: 'send', outcome: firstOutcome, reason: firstReason },
        { phase: 'defer', outcome: 'stale' },
      ]);
      expect(replacementEvents.some((e) => e.phase === 'defer' && e.outcome === 'ok')).toBe(true);

      // The stale defer (delayMs = 10_000 at now = 5_000) must not pull nextAttemptAt back to 15_000.
      expect(store.row(primaryRef).owner).toBeUndefined();
      expect(store.row(primaryRef).epoch).toBe(2n);
      expect(store.row(primaryRef).nextAttemptAt).toBe(25_000);
      expect(store.row(primaryRef).confirmed).toBe(false);
      expect(store.defers).toEqual([
        {
          reference: primaryRef,
          owner: store.claimedLeases[2]!.owner,
          epoch: '2',
          attempt: 2,
          delayMs: 20_000,
          outcome: secondOutcome,
          accepted: true,
          at: 5_000,
        },
        {
          reference: primaryRef,
          owner: staleLease.owner,
          epoch: '1',
          attempt: 1,
          delayMs: 10_000,
          outcome: firstOutcome,
          accepted: false,
          at: 5_000,
        },
      ]);

      // A stale confirmation from epoch 1 is also rejected.
      expect(await store.confirm(staleLease)).toBe(false);
      expect(store.row(primaryRef).confirmed).toBe(false);

      // Simulate dispatcher restart against retained store state.
      const restarted = new OutboxDispatcher(
        store,
        {
          send: async (value) => {
            sent.push(value);
          },
        },
        dispatcherOptions,
      );

      // Not claimable at the rejected stale deadline (15_000) or just before 25_000.
      store.now = 15_000;
      expect(await restarted.dispatchOnce({ reference: primaryRef })).toEqual(expectedResult({}));

      store.now = 24_999;
      expect(await restarted.dispatchOnce({ reference: primaryRef })).toEqual(expectedResult({}));

      // Claimable at the replacement's committed deadline (25_000) and confirms on epoch 3.
      store.now = 25_000;
      const recoveredResult = await restarted.dispatchOnce({ reference: primaryRef });
      expect(recoveredResult).toEqual(expectedResult({ claimed: 1, queued: 1 }));
      expect(store.row(primaryRef).confirmed).toBe(true);
      expect(store.row(primaryRef).owner).toBeUndefined();
      expect(store.row(primaryRef).epoch).toBe(3n);
      expect(store.row(primaryRef).attempt).toBe(3);

      expect(await restarted.dispatchOnce()).toEqual(expectedResult({}));
      expect(sent).toEqual([primaryRef, siblingRef, primaryRef, primaryRef]);
    },
  );

  it('rejects a late defer while the replacement still actively holds the lease', async () => {
    const primaryRef: Reference = { version: 1, id: 'late-defer-active-owner-primary' };
    const store = new StatefulFencedOutbox([{ reference: primaryRef, tenantId: 'tenant-alpha' }]);

    const oldDeferEntered = gate();
    const releaseOldDefer = gate();
    store.beforeDefer = async (lease) => {
      if (lease.epoch === '1') {
        oldDeferEntered.release();
        await releaseOldDefer.promise;
      }
    };

    const replacementSendEntered = gate();
    const releaseReplacementSend = gate();
    const sent: Reference[] = [];

    const oldDispatcher = new OutboxDispatcher(
      store,
      {
        send: async (value) => {
          sent.push(value);
          throw new QueueError('send', 'unknown', 'transport');
        },
      },
      dispatcherOptions,
    );

    const oldPass = oldDispatcher.dispatchOnce({ reference: primaryRef });
    await oldDeferEntered.promise;
    const staleOwner = store.row(primaryRef).owner!;

    store.now = store.row(primaryRef).leaseUntil;
    store.beforeDefer = undefined;

    const replacement = new OutboxDispatcher(
      store,
      {
        send: async (value) => {
          sent.push(value);
          replacementSendEntered.release();
          await releaseReplacementSend.promise;
        },
      },
      dispatcherOptions,
    );

    const replacementPass = replacement.dispatchOnce({ reference: primaryRef });
    await replacementSendEntered.promise;
    const activeOwner = store.row(primaryRef).owner!;
    expect(activeOwner).not.toBe(staleOwner);
    expect(store.row(primaryRef).epoch).toBe(2n);

    // Release old defer while replacement actively holds epoch 2.
    releaseOldDefer.release();
    expect(await oldPass).toEqual(expectedResult({ claimed: 1, stale: 1 }));
    expect(store.row(primaryRef).owner).toBe(activeOwner);
    expect(store.row(primaryRef).epoch).toBe(2n);
    expect(store.row(primaryRef).nextAttemptAt).toBe(0);
    expect(store.row(primaryRef).confirmed).toBe(false);

    releaseReplacementSend.release();
    expect(await replacementPass).toEqual(expectedResult({ claimed: 1, queued: 1 }));
    expect(store.row(primaryRef).confirmed).toBe(true);
    expect(store.row(primaryRef).owner).toBeUndefined();
    expect(store.row(primaryRef).epoch).toBe(2n);
    expect(sent).toEqual([primaryRef, primaryRef]);
  });
});
