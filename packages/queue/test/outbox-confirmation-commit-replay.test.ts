import { describe, expect, it } from 'vitest';
import type { Reference } from '../src/protocol.js';
import {
  OutboxDispatcher,
  type OutboxDispatchEvent,
  type OutboxLease,
  type OutboxStore,
} from '../src/outbox-dispatcher.js';

type Row = {
  reference: Reference;
  owner: string | undefined;
  epoch: bigint;
  leaseUntil: number;
  confirmed: boolean;
};

type ConfirmationFault = 'before-commit' | 'after-commit' | undefined;

class ConfirmationOutbox implements OutboxStore {
  now = 0;
  fault: ConfirmationFault;
  readonly rows = new Map<string, Row>();
  readonly leases: OutboxLease[] = [];

  constructor(fault: ConfirmationFault, references: Reference[]) {
    this.fault = fault;
    for (const reference of references) {
      this.rows.set(reference.id, {
        reference: { ...reference },
        owner: undefined,
        epoch: 0n,
        leaseUntil: 0,
        confirmed: false,
      });
    }
  }

  async claim({ owner, limit, leaseMs, reference }: Parameters<OutboxStore['claim']>[0]) {
    const candidates = reference
      ? [this.rows.get(reference.id)].filter((row): row is Row => row !== undefined)
      : [...this.rows.values()];
    const claimed: OutboxLease[] = [];
    for (const row of candidates) {
      if (claimed.length >= limit) break;
      if (row.confirmed || (row.owner !== undefined && this.now < row.leaseUntil)) continue;
      row.owner = owner;
      row.epoch += 1n;
      row.leaseUntil = this.now + leaseMs;
      const lease: OutboxLease = {
        reference: { ...row.reference },
        tenantId: 'fixture-tenant',
        owner,
        epoch: row.epoch.toString(),
        attempt: Number(row.epoch),
      };
      this.leases.push(lease);
      claimed.push(lease);
    }
    return claimed;
  }

  async confirm(lease: OutboxLease): Promise<boolean> {
    const row = this.rows.get(lease.reference.id);
    if (
      !row ||
      row.confirmed ||
      row.owner !== lease.owner ||
      row.epoch.toString() !== lease.epoch
    ) {
      return false;
    }
    if (lease.reference.id === primary.id && this.fault === 'before-commit') {
      throw new Error('confirmation response unavailable');
    }
    row.confirmed = true;
    row.owner = undefined;
    if (lease.reference.id === primary.id && this.fault === 'after-commit') {
      throw new Error('confirmation response unavailable');
    }
    return true;
  }

  async defer(): Promise<boolean> {
    throw new Error('send succeeds in these scenarios');
  }
}

const primary: Reference = { version: 1, id: 'confirmation-primary' };
const sibling: Reference = { version: 1, id: 'confirmation-sibling' };
const options = { batchSize: 2, concurrency: 2, leaseMs: 5_000, deadlineMs: 1_000 };
const empty = {
  claimed: 0,
  queued: 0,
  deferred: 0,
  stale: 0,
  recoverable: 0,
  unavailable: false,
};

describe('outbox confirmation acknowledgement loss across dispatcher replacement', () => {
  for (const passKind of ['targeted', 'polling'] as const) {
    for (const fault of ['before-commit', 'after-commit'] as const) {
      it(`${passKind} pass recovers a ${fault} confirmation fault`, async () => {
        const store = new ConfirmationOutbox(fault, [primary, sibling]);
        const events: OutboxDispatchEvent[] = [];
        const received: Reference[] = [];
        const queue = {
          send: async (reference: Reference) => {
            expect(Object.keys(reference).sort()).toEqual(['id', 'version']);
            received.push({ ...reference });
          },
        };
        const makeDispatcher = () =>
          new OutboxDispatcher(store, queue, {
            ...options,
            onEvent: (event) => events.push(event),
          });
        const first = makeDispatcher();

        if (passKind === 'targeted') {
          expect(await first.dispatchOnce({ reference: primary })).toEqual({
            ...empty,
            claimed: 1,
            recoverable: 1,
          });
          store.fault = undefined;
          expect(await first.dispatchOnce({ reference: sibling })).toMatchObject({
            ...empty,
            claimed: 1,
            queued: 1,
          });
          store.fault = fault;
        } else {
          expect(await first.dispatchOnce()).toMatchObject({
            ...empty,
            claimed: 2,
            queued: 1,
            recoverable: 1,
          });
        }

        const firstLease = store.leases.find((lease) => lease.reference.id === primary.id)!;
        expect(events).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ phase: 'send', outcome: 'ok' }),
            expect.objectContaining({
              phase: 'confirm',
              outcome: 'unavailable',
              reason: 'store',
            }),
          ]),
        );
        expect(store.rows.get(sibling.id)?.confirmed).toBe(true);

        // Replace the dispatcher while retaining only the store rows and queue receiver.
        const restarted = makeDispatcher();
        store.fault = undefined;
        store.now = 4_999;
        const early =
          passKind === 'targeted'
            ? await restarted.dispatchOnce({ reference: primary })
            : await restarted.dispatchOnce();
        expect(early).toEqual(empty);

        if (fault === 'after-commit') {
          store.now = 5_000;
          const afterCommit =
            passKind === 'targeted'
              ? await restarted.dispatchOnce({ reference: primary })
              : await restarted.dispatchOnce();
          expect(afterCommit).toEqual(empty);
          expect(store.rows.get(primary.id)?.confirmed).toBe(true);
          expect(store.leases).toHaveLength(2);
          expect(received.filter((reference) => reference.id === primary.id)).toEqual([primary]);
        } else {
          store.now = 5_000;
          const recovered =
            passKind === 'targeted'
              ? await restarted.dispatchOnce({ reference: primary })
              : await restarted.dispatchOnce();
          expect(recovered).toMatchObject({ ...empty, claimed: 1, queued: 1 });
          const freshLease = store.leases.at(-1)!;
          expect(freshLease.reference).toEqual(firstLease.reference);
          expect(freshLease.owner).not.toBe(firstLease.owner);
          expect(freshLease.epoch).not.toBe(firstLease.epoch);
          expect(store.rows.get(primary.id)?.confirmed).toBe(true);
          expect(received.filter((reference) => reference.id === primary.id)).toEqual([
            primary,
            primary,
          ]);
        }

        expect(store.rows.get(sibling.id)?.confirmed).toBe(true);
        expect(
          passKind === 'targeted'
            ? await restarted.dispatchOnce({ reference: sibling })
            : await restarted.dispatchOnce(),
        ).toEqual(empty);
      });
    }
  }
});
