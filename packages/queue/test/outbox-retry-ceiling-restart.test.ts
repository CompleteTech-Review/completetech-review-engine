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

type InitialRow = {
  reference: Reference;
  tenantId: string;
  attempt?: number;
  epoch?: bigint;
  nextAttemptAt?: number;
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
  dueAt: number | undefined;
};

type RecordedConfirm = {
  reference: Reference;
  owner: string;
  epoch: string;
  attempt: number;
  accepted: boolean;
  at: number;
};

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

class ControlledOutboxStore implements OutboxStore {
  now = 0;
  readonly rows = new Map<string, RowState>();
  readonly claimedLeases: OutboxLease[] = [];
  readonly defers: RecordedDefer[] = [];
  readonly confirms: RecordedConfirm[] = [];

  constructor(initialRows: InitialRow[]) {
    for (const entry of initialRows) {
      this.rows.set(entry.reference.id, {
        reference: { ...entry.reference },
        tenantId: entry.tenantId,
        owner: undefined,
        epoch: entry.epoch ?? 0n,
        leaseUntil: 0,
        nextAttemptAt: entry.nextAttemptAt ?? 0,
        confirmed: false,
        attempt: entry.attempt ?? 0,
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
    const row = this.rows.get(lease.reference.id);
    const accepted = row !== undefined && this.isCurrent(row, lease);
    let dueAt: number | undefined;
    if (accepted && row) {
      dueAt = this.now + retry.delayMs;
      row.nextAttemptAt = dueAt;
      row.owner = undefined;
    }
    this.defers.push({
      reference: { ...lease.reference },
      owner: lease.owner,
      epoch: lease.epoch,
      attempt: lease.attempt,
      delayMs: retry.delayMs,
      outcome: retry.outcome,
      accepted,
      at: this.now,
      dueAt,
    });
    return accepted;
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
}

const agedRef: Reference = { version: 1, id: 'aged-ref' };
const freshRef: Reference = { version: 1, id: 'fresh-ref' };

const dispatcherOptions = {
  batchSize: 4,
  concurrency: 2,
  leaseMs: 5_000,
  deadlineMs: 1_000,
  initialRetryMs: 1_000,
  maxRetryMs: 300_000,
};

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

function createDispatcher(
  store: ControlledOutboxStore,
  behavior: (reference: Reference) => Promise<void> | void,
  events: OutboxDispatchEvent[],
): { dispatcher: OutboxDispatcher; queue: OpaqueReferenceQueue } {
  const queue = new OpaqueReferenceQueue(behavior);
  const dispatcher = new OutboxDispatcher(store, queue, {
    ...dispatcherOptions,
    onEvent: (event) => events.push(event),
  });
  return { dispatcher, queue };
}

describe('outbox backoff at the retry ceiling across dispatcher replacement', () => {
  it('steps through the cap with alternating outcomes while keeping a newly failing row independent', async () => {
    const store = new ControlledOutboxStore([
      { reference: agedRef, tenantId: 'tenant-aged', attempt: 7, epoch: 7n },
      { reference: freshRef, tenantId: 'tenant-fresh', attempt: 0, epoch: 0n },
    ]);
    const events: OutboxDispatchEvent[] = [];

    const agedFailures: Array<{
      attempt: number;
      epoch: string;
      delayMs: number;
      error: QueueError;
      outcome: 'failed' | 'unknown';
      reason: 'service' | 'transport' | 'timeout';
    }> = [
      {
        attempt: 8,
        epoch: '8',
        delayMs: 128_000,
        error: new QueueError('send', 'failed', 'service'),
        outcome: 'failed',
        reason: 'service',
      },
      {
        attempt: 9,
        epoch: '9',
        delayMs: 256_000,
        error: new QueueError('send', 'unknown', 'transport'),
        outcome: 'unknown',
        reason: 'transport',
      },
      {
        attempt: 10,
        epoch: '10',
        delayMs: 300_000,
        error: new QueueError('send', 'failed', 'service'),
        outcome: 'failed',
        reason: 'service',
      },
      {
        attempt: 11,
        epoch: '11',
        delayMs: 300_000,
        error: new QueueError('send', 'unknown', 'timeout'),
        outcome: 'unknown',
        reason: 'timeout',
      },
    ];

    const agedSends: Reference[] = [];
    const freshSends: Reference[] = [];
    const agedOwners = new Set<string>();

    // Drive agedRef up to and past the cap, replacing OutboxDispatcher on every pass.
    for (const step of agedFailures) {
      const passEvents: OutboxDispatchEvent[] = [];
      const { dispatcher, queue } = createDispatcher(
        store,
        (ref) => {
          expect(ref).toEqual(agedRef);
          throw step.error;
        },
        passEvents,
      );
      const result = await dispatcher.dispatchOnce({ reference: agedRef });
      expect(result).toEqual({ ...emptyResult(), claimed: 1, deferred: 1 });
      agedSends.push(...queue.sent);
      events.push(...passEvents);

      const defer = store.defers.at(-1)!;
      expect(defer).toMatchObject({
        reference: agedRef,
        epoch: step.epoch,
        attempt: step.attempt,
        delayMs: step.delayMs,
        outcome: step.outcome,
        accepted: true,
        dueAt: store.now + step.delayMs,
      });
      agedOwners.add(defer.owner);

      // Fixed-label event records the send outcome independently of dispatch counters.
      expect(passEvents.filter((event) => event.phase === 'send')).toEqual([
        expect.objectContaining({ outcome: step.outcome, reason: step.reason }),
      ]);
      expect(passEvents.filter((event) => event.phase === 'defer')).toEqual([
        expect.objectContaining({ outcome: 'ok' }),
      ]);

      // Replace dispatcher and confirm agedRef cannot be claimed 1 ms before its due time.
      const dueAt = store.row(agedRef).nextAttemptAt;
      store.now = dueAt - 1;
      const earlyCheck = createDispatcher(store, () => {}, events);
      expect(await earlyCheck.dispatcher.dispatchOnce({ reference: agedRef })).toEqual(
        emptyResult(),
      );
      expect(earlyCheck.queue.sent).toEqual([]);

      store.now = dueAt;
    }

    expect(agedOwners.size).toBe(agedFailures.length);

    // Run freshRef alongside the still-unconfirmed agedRef (now due again at the cap).
    // Reset freshRef's clock window by claiming it explicitly before confirming agedRef.
    const freshStart = store.now;
    const freshFailures: Array<{
      attempt: number;
      epoch: string;
      delayMs: number;
      error: QueueError;
      outcome: 'failed' | 'unknown';
    }> = [
      {
        attempt: 1,
        epoch: '1',
        delayMs: 1_000,
        error: new QueueError('send', 'unknown', 'transport'),
        outcome: 'unknown',
      },
      {
        attempt: 2,
        epoch: '2',
        delayMs: 2_000,
        error: new QueueError('send', 'failed', 'service'),
        outcome: 'failed',
      },
      {
        attempt: 3,
        epoch: '3',
        delayMs: 4_000,
        error: new QueueError('send', 'unknown', 'timeout'),
        outcome: 'unknown',
      },
    ];

    for (const step of freshFailures) {
      const { dispatcher, queue } = createDispatcher(
        store,
        () => {
          throw step.error;
        },
        events,
      );
      expect(await dispatcher.dispatchOnce({ reference: freshRef })).toEqual({
        ...emptyResult(),
        claimed: 1,
        deferred: 1,
      });
      freshSends.push(...queue.sent);
      expect(store.defers.at(-1)).toMatchObject({
        reference: freshRef,
        epoch: step.epoch,
        attempt: step.attempt,
        delayMs: step.delayMs,
        outcome: step.outcome,
        accepted: true,
        dueAt: store.now + step.delayMs,
      });
      store.now += step.delayMs;
    }

    expect(store.now).toBe(freshStart + 7_000);

    // Confirm both rows under their original references using fresh replacement dispatchers.
    const finalPass = createDispatcher(store, () => {}, events);
    expect(await finalPass.dispatcher.dispatchOnce()).toEqual({
      ...emptyResult(),
      claimed: 2,
      queued: 2,
    });
    expect(finalPass.queue.sent).toEqual([agedRef, freshRef]);

    agedSends.push(agedRef);
    freshSends.push(freshRef);
    expect(agedSends).toEqual([agedRef, agedRef, agedRef, agedRef, agedRef]);
    expect(freshSends).toEqual([freshRef, freshRef, freshRef, freshRef]);

    expect(store.confirms.filter((entry) => entry.reference.id === agedRef.id)).toEqual([
      expect.objectContaining({
        reference: agedRef,
        epoch: '12',
        attempt: 12,
        accepted: true,
      }),
    ]);
    expect(store.confirms.filter((entry) => entry.reference.id === freshRef.id)).toEqual([
      expect.objectContaining({
        reference: freshRef,
        epoch: '4',
        attempt: 4,
        accepted: true,
      }),
    ]);

    expect(store.row(agedRef).confirmed).toBe(true);
    expect(store.row(freshRef).confirmed).toBe(true);
    expect(await createDispatcher(store, () => {}, events).dispatcher.dispatchOnce()).toEqual(
      emptyResult(),
    );
  });

  it('stays pinned at maxRetryMs through and past exponent 30 without leaking attempts to a new row', async () => {
    const store = new ControlledOutboxStore([
      { reference: agedRef, tenantId: 'tenant-aged', attempt: 29, epoch: 29n },
      { reference: freshRef, tenantId: 'tenant-fresh', attempt: 0, epoch: 0n },
    ]);
    const events: OutboxDispatchEvent[] = [];

    // Attempts 30..33 span exponent 29, exponent 30, and two attempts clamped past exponent 30.
    const expectedOutcomes: Array<'failed' | 'unknown'> = [
      'failed',
      'unknown',
      'failed',
      'unknown',
    ];
    for (const [index, outcome] of expectedOutcomes.entries()) {
      const attempt = 30 + index;
      const epoch = String(30 + index);
      const { dispatcher } = createDispatcher(
        store,
        () => {
          throw new QueueError('send', outcome, outcome === 'failed' ? 'service' : 'transport');
        },
        events,
      );
      expect(await dispatcher.dispatchOnce({ reference: agedRef })).toEqual({
        ...emptyResult(),
        claimed: 1,
        deferred: 1,
      });

      const recorded = store.defers.at(-1)!;
      expect(Number.isFinite(recorded.delayMs)).toBe(true);
      expect(Number.isInteger(recorded.delayMs)).toBe(true);
      expect(recorded).toMatchObject({
        reference: agedRef,
        attempt,
        epoch,
        delayMs: dispatcherOptions.maxRetryMs,
        outcome,
        accepted: true,
        dueAt: store.now + dispatcherOptions.maxRetryMs,
      });

      // Verify no early claim just before the capped due time.
      const dueAt = store.row(agedRef).nextAttemptAt;
      store.now = dueAt - 1;
      const earlyCheck = createDispatcher(store, () => {}, events);
      expect(await earlyCheck.dispatcher.dispatchOnce({ reference: agedRef })).toEqual(
        emptyResult(),
      );
      expect(earlyCheck.queue.sent).toEqual([]);

      store.now = dueAt;
    }

    // Confirm a newly failing row still starts at exponent 0 (1_000 ms), then 2_000 ms.
    for (const [index, expectedDelay] of [1_000, 2_000].entries()) {
      const outcome = index % 2 === 0 ? 'failed' : 'unknown';
      const { dispatcher } = createDispatcher(
        store,
        () => {
          throw new QueueError('send', outcome, outcome === 'failed' ? 'service' : 'timeout');
        },
        events,
      );
      expect(await dispatcher.dispatchOnce({ reference: freshRef })).toEqual({
        ...emptyResult(),
        claimed: 1,
        deferred: 1,
      });
      expect(store.defers.at(-1)).toMatchObject({
        reference: freshRef,
        attempt: index + 1,
        epoch: String(index + 1),
        delayMs: expectedDelay,
        outcome,
        accepted: true,
      });
      store.now += expectedDelay;
    }

    // Confirm both rows under their original references.
    const agedDeferLeases = store.claimedLeases.filter(
      (lease) => lease.reference.id === agedRef.id,
    );
    const confirmation = createDispatcher(store, () => {}, events);
    expect(await confirmation.dispatcher.dispatchOnce()).toEqual({
      ...emptyResult(),
      claimed: 2,
      queued: 2,
    });
    expect(confirmation.queue.sent).toEqual([agedRef, freshRef]);

    expect(store.confirms).toEqual([
      expect.objectContaining({
        reference: agedRef,
        attempt: 34,
        epoch: '34',
        accepted: true,
      }),
      expect.objectContaining({
        reference: freshRef,
        attempt: 3,
        epoch: '3',
        accepted: true,
      }),
    ]);

    // Every earlier aged lease is fenced on both confirm and defer.
    for (const staleLease of agedDeferLeases) {
      expect(await store.confirm(staleLease)).toBe(false);
      expect(await store.defer(staleLease, { delayMs: 100, outcome: 'unknown' })).toBe(false);
    }
    expect(store.row(agedRef).confirmed).toBe(true);
    expect(store.row(agedRef).epoch).toBe(34n);
    expect(store.row(freshRef).confirmed).toBe(true);
    expect(store.row(freshRef).epoch).toBe(3n);
  });

  it('preserves bigint string epochs and fences an expired high-attempt lease across replacement', async () => {
    const startingEpoch = 9007199254740992n;
    const store = new ControlledOutboxStore([
      {
        reference: agedRef,
        tenantId: 'tenant-aged',
        attempt: 31,
        epoch: startingEpoch,
      },
    ]);
    const events: OutboxDispatchEvent[] = [];

    const stalledEvents: OutboxDispatchEvent[] = [];
    const firstEntered = gate();
    const releaseFirst = gate();
    const stalled = createDispatcher(
      store,
      async () => {
        firstEntered.release();
        await releaseFirst.promise;
        throw new QueueError('send', 'failed', 'service');
      },
      stalledEvents,
    );

    const stalledPass = stalled.dispatcher.dispatchOnce({ reference: agedRef });
    await firstEntered.promise;
    const staleLease = store.claimedLeases[0]!;
    expect(staleLease.attempt).toBe(32);
    expect(staleLease.epoch).toBe('9007199254740993');

    // Before lease expiry, a replacement dispatcher cannot claim the row.
    store.now = dispatcherOptions.leaseMs - 1;
    const tooEarly = createDispatcher(store, () => {}, events);
    expect(await tooEarly.dispatcher.dispatchOnce({ reference: agedRef })).toEqual(emptyResult());
    expect(tooEarly.queue.sent).toEqual([]);

    // At lease expiry, replacement reclaims with the next bigint epoch and defers at the cap.
    store.now = dispatcherOptions.leaseMs;
    const replacementEvents: OutboxDispatchEvent[] = [];
    const replacement = createDispatcher(
      store,
      () => {
        throw new QueueError('send', 'unknown', 'transport');
      },
      replacementEvents,
    );
    expect(await replacement.dispatcher.dispatchOnce({ reference: agedRef })).toEqual({
      ...emptyResult(),
      claimed: 1,
      deferred: 1,
    });
    const replacementLease = store.claimedLeases[1]!;
    expect(replacementLease.attempt).toBe(33);
    expect(replacementLease.epoch).toBe('9007199254740994');
    expect(replacementLease.owner).not.toBe(staleLease.owner);
    expect(store.row(agedRef).nextAttemptAt).toBe(
      dispatcherOptions.leaseMs + dispatcherOptions.maxRetryMs,
    );
    expect(replacementEvents.filter((event) => event.phase === 'send')).toEqual([
      expect.objectContaining({ outcome: 'unknown', reason: 'transport' }),
    ]);

    // When the stalled first pass finishes, its defer is rejected as stale without changing due time.
    const stalledOutcomeBefore = store.row(agedRef).nextAttemptAt;
    releaseFirst.release();
    expect(await stalledPass).toEqual({
      ...emptyResult(),
      claimed: 1,
      stale: 1,
    });
    expect(stalledEvents.filter((event) => event.phase === 'send')).toEqual([
      expect.objectContaining({ outcome: 'failed', reason: 'service' }),
    ]);
    expect(stalledEvents.filter((event) => event.phase === 'defer')).toEqual([
      expect.objectContaining({ outcome: 'stale' }),
    ]);
    expect(store.defers.at(-1)).toMatchObject({
      reference: agedRef,
      owner: staleLease.owner,
      epoch: '9007199254740993',
      attempt: 32,
      delayMs: dispatcherOptions.maxRetryMs,
      outcome: 'failed',
      accepted: false,
      dueAt: undefined,
    });
    expect(store.row(agedRef).nextAttemptAt).toBe(stalledOutcomeBefore);
    expect(store.row(agedRef).epoch).toBe(9007199254740994n);

    // Still unclaimable 1 ms before the capped due time.
    store.now = stalledOutcomeBefore - 1;
    expect(
      await createDispatcher(store, () => {}, events).dispatcher.dispatchOnce({
        reference: agedRef,
      }),
    ).toEqual(emptyResult());

    // Confirm at the capped due time under the original reference.
    store.now = stalledOutcomeBefore;
    const finalPass = createDispatcher(store, () => {}, events);
    expect(await finalPass.dispatcher.dispatchOnce({ reference: agedRef })).toEqual({
      ...emptyResult(),
      claimed: 1,
      queued: 1,
    });
    expect(finalPass.queue.sent).toEqual([agedRef]);
    expect(store.confirms.at(-1)).toMatchObject({
      reference: agedRef,
      attempt: 34,
      epoch: '9007199254740995',
      accepted: true,
    });
    expect(await store.confirm(staleLease)).toBe(false);
    expect(await store.confirm(replacementLease)).toBe(false);
  });
});
