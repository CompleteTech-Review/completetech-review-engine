import { describe, expect, it } from 'vitest';
import { commitLedgerMovement, type LedgerMovementStore } from '../src/ledger-movement-commit.js';
import {
  reconcileLedgerPostings,
  type LedgerLeg,
  type LedgerMovement,
} from '../src/ledger-postings.js';

const movement: LedgerMovement = {
  tenantId: 'tenant-a',
  key: 'movement-1',
  debitAccount: 'usage',
  creditAccount: 'reserve',
  units: 12001n,
};

function transactionalStore(
  options: { failBeforeCommit?: boolean; loseAckAfterCommit?: boolean } = {},
) {
  const rows: LedgerLeg[] = [];
  const locks = new Map<string, Promise<void>>();
  const store: LedgerMovementStore = {
    async insertOrReadPair(scope, requested) {
      const id = `${scope.tenantId}\0${scope.key}`;
      const previous = locks.get(id) ?? Promise.resolve();
      let unlock!: () => void;
      const current = new Promise<void>((resolve) => (unlock = resolve));
      locks.set(
        id,
        previous.then(() => current),
      );
      await previous;
      try {
        const retained = rows.filter(
          (row) => row.tenantId === scope.tenantId && row.key === scope.key,
        );
        if (retained.length) return { kind: 'retained', legs: retained.map((row) => ({ ...row })) };
        if (options.failBeforeCommit) throw new Error('storage failed before commit');
        rows.push(...requested.map((row) => ({ ...row })));
        if (options.loseAckAfterCommit) {
          options.loseAckAfterCommit = false;
          throw new Error('acknowledgement lost');
        }
        return { kind: 'inserted', legs: requested.map((row) => ({ ...row })) };
      } finally {
        unlock();
      }
    },
  };
  return { store, rows };
}

describe('commitLedgerMovement', () => {
  it('atomically posts a balanced pair and returns an exact replay', async () => {
    const { store, rows } = transactionalStore();
    await expect(commitLedgerMovement(store, movement)).resolves.toEqual({
      status: 'posted',
      legs: [
        { tenantId: 'tenant-a', key: 'movement-1', account: 'usage', units: -12001n },
        { tenantId: 'tenant-a', key: 'movement-1', account: 'reserve', units: 12001n },
      ],
    });
    await expect(commitLedgerMovement(store, { ...movement })).resolves.toMatchObject({
      status: 'replayed',
    });
    expect(rows).toHaveLength(2);
    expect(reconcileLedgerPostings(rows)).toEqual([]);
    const totals = new Map<string, bigint>();
    for (const leg of rows) totals.set(leg.account, (totals.get(leg.account) ?? 0n) + leg.units);
    expect(totals).toEqual(
      new Map([
        ['usage', -12001n],
        ['reserve', 12001n],
      ]),
    );
  });

  it('owns the requested movement before awaiting storage', async () => {
    let release!: () => void;
    let captured: readonly LedgerLeg[] = [];
    const gate = new Promise<void>((resolve) => (release = resolve));
    const store: LedgerMovementStore = {
      async insertOrReadPair(_scope, requested) {
        captured = requested;
        await gate;
        return { kind: 'inserted', legs: captured };
      },
    };
    const mutable = { ...movement };
    const pending = commitLedgerMovement(store, mutable);
    mutable.tenantId = 'tenant-b';
    mutable.key = 'changed';
    mutable.debitAccount = 'changed-account';
    mutable.units = 9n;
    release();
    await expect(pending).resolves.toMatchObject({
      status: 'posted',
      legs: [
        { tenantId: 'tenant-a', key: 'movement-1', units: -12001n },
        { tenantId: 'tenant-a', key: 'movement-1', units: 12001n },
      ],
    });
  });

  it('serializes concurrent identical submissions into one pair and a replay', async () => {
    const { store, rows } = transactionalStore();
    const results = await Promise.all(
      Array.from({ length: 12 }, () => commitLedgerMovement(store, movement)),
    );
    expect(rows).toHaveLength(2);
    expect(results.filter((result) => result.status === 'posted')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'replayed')).toHaveLength(11);
  });

  it('rejects changed amounts, reversed accounts, partial pairs and mismatched scope', async () => {
    for (const retained of [
      [
        { tenantId: movement.tenantId, key: movement.key, account: 'usage', units: -12000n },
        { tenantId: movement.tenantId, key: movement.key, account: 'reserve', units: 12000n },
      ],
      [
        { tenantId: movement.tenantId, key: movement.key, account: 'reserve', units: -12001n },
        { tenantId: movement.tenantId, key: movement.key, account: 'usage', units: 12001n },
      ],
      [{ tenantId: movement.tenantId, key: movement.key, account: 'usage', units: -12001n }],
      [
        { tenantId: 'tenant-b', key: movement.key, account: 'usage', units: -12001n },
        { tenantId: 'tenant-b', key: movement.key, account: 'reserve', units: 12001n },
      ],
    ]) {
      const store: LedgerMovementStore = {
        async insertOrReadPair() {
          return { kind: 'retained', legs: retained };
        },
      };
      await expect(commitLedgerMovement(store, movement)).rejects.toThrow();
    }
  });

  it('leaves no rows when storage fails before commit', async () => {
    const { store, rows } = transactionalStore({ failBeforeCommit: true });
    await expect(commitLedgerMovement(store, movement)).rejects.toThrow(
      'storage failed before commit',
    );
    expect(rows).toEqual([]);
  });

  it('recovers a lost acknowledgement as an exact replay', async () => {
    const { store, rows } = transactionalStore({ loseAckAfterCommit: true });
    await expect(commitLedgerMovement(store, movement)).rejects.toThrow('acknowledgement lost');
    await expect(commitLedgerMovement(store, movement)).resolves.toMatchObject({
      status: 'replayed',
    });
    expect(rows).toHaveLength(2);
  });
});
