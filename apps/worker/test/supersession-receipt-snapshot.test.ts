import { describe, expect, it, vi } from 'vitest';
import type { SupersededReservationResult } from '@ctr/db';
import { createSupersessionSettlement } from '../src/supersession-settlement.js';

const binding = {
  tenantId: 'tenant-1',
  repositoryId: 'repo-1',
  pullNumber: 7,
  runId: 'run-old',
  headSha: 'abc123',
};

const confirmed = {
  ...binding,
  outcome: 'cancelled' as const,
  stale: true,
  usageComplete: true,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

function setup() {
  const verify = vi.fn(async () => confirmed);
  const settle = vi.fn(async (): Promise<SupersededReservationResult[]> => [
    { reservationId: 'r-1', status: 'settled', settlementId: 's-1', action: 'settled' },
  ]);
  return { verify, settle, c: createSupersessionSettlement({ verify, settle }) };
}

describe('supersession receipt snapshot', () => {
  it('reads each receipt field once and ignores changing getters and extra properties', async () => {
    const reads = { reservationId: 0, status: 0, settlementId: 0, action: 0 };
    const row = {
      extra: 'should-not-leak',
      get reservationId() {
        reads.reservationId += 1;
        return reads.reservationId === 1 ? 'r-1' : 'r-tampered';
      },
      get status() {
        reads.status += 1;
        return reads.status === 1 ? 'settled' : 'reserved';
      },
      get settlementId() {
        reads.settlementId += 1;
        return reads.settlementId === 1 ? 's-1' : null;
      },
      get action() {
        reads.action += 1;
        return reads.action === 1 ? ('settled' as const) : ('already_closed' as const);
      },
    };
    const { c, settle } = setup();
    settle.mockResolvedValueOnce([row as unknown as SupersededReservationResult]);

    const result = await c.supersede(binding);

    expect(reads).toEqual({ reservationId: 1, status: 1, settlementId: 1, action: 1 });
    expect(result).toEqual({
      kind: 'settled',
      reservations: [
        { reservationId: 'r-1', status: 'settled', settlementId: 's-1', action: 'settled' },
      ],
    });
    if (result.kind === 'settled') {
      expect(Object.keys(result.reservations[0]!).sort()).toEqual([
        'action',
        'reservationId',
        'settlementId',
        'status',
      ]);
    }
  });

  it('snapshots earlier rows before reading later rows that mutate them', async () => {
    const first: SupersededReservationResult = {
      reservationId: 'r-1',
      status: 'settled',
      settlementId: 's-1',
      action: 'settled',
    };
    const rows: SupersededReservationResult[] = [first];
    const second = {
      get reservationId() {
        first.reservationId = 'r-mutated';
        first.status = 'reserved';
        first.settlementId = null;
        first.action = 'already_closed';
        rows.push({
          reservationId: 'r-injected',
          status: 'reserved',
          settlementId: null,
          action: 'already_closed',
        });
        return 'r-2';
      },
      status: 'released',
      settlementId: 's-2',
      action: 'already_closed' as const,
    };
    rows.push(second as unknown as SupersededReservationResult);

    const { c, settle } = setup();
    settle.mockResolvedValueOnce(rows);

    const result = await c.supersede(binding);

    expect(result).toEqual({
      kind: 'settled',
      reservations: [
        { reservationId: 'r-1', status: 'settled', settlementId: 's-1', action: 'settled' },
        { reservationId: 'r-2', status: 'released', settlementId: 's-2', action: 'already_closed' },
      ],
    });
  });

  it('preserves empty valid receipts and existing status semantics', async () => {
    const empty = setup();
    empty.settle.mockResolvedValueOnce([]);
    await expect(empty.c.supersede(binding)).resolves.toEqual({
      kind: 'settled',
      reservations: [],
    });

    const closed = setup();
    closed.settle.mockResolvedValueOnce([
      { reservationId: 'r-1', status: 'released', settlementId: 's-1', action: 'already_closed' },
      { reservationId: 'r-2', status: 'settled', settlementId: 's-2', action: 'settled' },
    ]);
    await expect(closed.c.supersede(binding)).resolves.toEqual({
      kind: 'settled',
      reservations: [
        { reservationId: 'r-1', status: 'released', settlementId: 's-1', action: 'already_closed' },
        { reservationId: 'r-2', status: 'settled', settlementId: 's-2', action: 'settled' },
      ],
    });
  });

  it('yields pending for non-arrays, sparse arrays, incomplete rows, invalid status, and duplicate ids', async () => {
    const sparse: SupersededReservationResult[] = [];
    sparse.length = 1;

    const badReceipts: unknown[] = [
      null,
      'not-an-array',
      sparse,
      [null],
      [
        { reservationId: 'r-1', status: 'settled', settlementId: 's-1', action: 'settled' },
        { reservationId: 'r-1', status: 'settled', settlementId: 's-2', action: 'settled' },
      ],
      [{ reservationId: '   ', status: 'settled', settlementId: 's-1', action: 'settled' }],
      [{ reservationId: 'r-1', status: 'settled', settlementId: '', action: 'settled' }],
      [{ reservationId: 'r-1', status: 'settled', settlementId: null, action: 'settled' }],
      [{ reservationId: 'r-1', status: 'released', settlementId: 's-1', action: 'settled' }],
      [
        {
          reservationId: 'r-1',
          status: 'reserved',
          settlementId: 's-1',
          action: 'already_closed',
        },
      ],
      [{ reservationId: 'r-1', status: 123, settlementId: 's-1', action: 'already_closed' }],
      [{ reservationId: 'r-1', status: 'settled', settlementId: 's-1', action: 'other' }],
    ];

    for (const receipt of badReceipts) {
      const { c, settle } = setup();
      settle.mockResolvedValueOnce(receipt as SupersededReservationResult[]);
      await expect(c.supersede(binding)).resolves.toEqual({ kind: 'pending' });
    }
  });

  it('isolates concurrent callers and cached results from caller mutation', async () => {
    const gate = deferred<SupersededReservationResult[]>();
    const { c, settle } = setup();
    settle.mockReturnValueOnce(gate.promise);

    const first = c.supersede(binding);
    const second = c.supersede(binding);
    gate.resolve([
      { reservationId: 'r-1', status: 'settled', settlementId: 's-1', action: 'settled' },
    ]);

    const [a, b] = await Promise.all([first, second]);
    expect(a.kind).toBe('settled');
    expect(b.kind).toBe('settled');
    if (a.kind === 'settled' && b.kind === 'settled') {
      a.reservations[0]!.reservationId = 'caller-mutated';
      a.reservations.push({
        reservationId: 'caller-extra',
        status: 'settled',
        settlementId: 's-x',
        action: 'settled',
      });
      expect(b.reservations).toEqual([
        { reservationId: 'r-1', status: 'settled', settlementId: 's-1', action: 'settled' },
      ]);
    }

    const cached = await c.retry(binding);
    expect(cached).toEqual({
      kind: 'settled',
      reservations: [
        { reservationId: 'r-1', status: 'settled', settlementId: 's-1', action: 'settled' },
      ],
    });
    expect(settle).toHaveBeenCalledOnce();
  });

  it('revalidates on retry after a bad receipt without executing model calls and keeps drain ordering', async () => {
    const { c, verify, settle } = setup();
    const callDone = deferred<string>();
    const inFlight = c.execute(binding, () => callDone.promise);

    settle
      .mockResolvedValueOnce([
        { reservationId: 'r-1', status: 'settled', settlementId: null, action: 'settled' },
      ])
      .mockResolvedValueOnce([
        { reservationId: 'r-1', status: 'settled', settlementId: 's-1', action: 'settled' },
      ]);

    const pendingAttempt = c.supersede(binding);
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();

    callDone.resolve('late');
    await expect(inFlight).resolves.toEqual({ kind: 'discarded' });
    await expect(pendingAttempt).resolves.toEqual({ kind: 'pending' });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);

    const lateExecutor = vi.fn(async () => 'unexpected');
    await expect(c.execute(binding, lateExecutor)).rejects.toThrow();
    expect(lateExecutor).not.toHaveBeenCalled();

    await expect(c.retry(binding)).resolves.toEqual({
      kind: 'settled',
      reservations: [
        { reservationId: 'r-1', status: 'settled', settlementId: 's-1', action: 'settled' },
      ],
    });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(settle).toHaveBeenCalledTimes(2);
    expect(lateExecutor).not.toHaveBeenCalled();
  });
});
