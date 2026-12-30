import { describe, expect, it, vi } from 'vitest';
import type { SupersededReservationResult } from '@ctr/db';
import { createSupersessionSettlement } from '../src/supersession-settlement.js';

const binding = {
  tenantId: 'tenant',
  repositoryId: 'repo',
  pullNumber: 1,
  runId: 'run',
  headSha: 'head',
};
const confirmation = {
  ...binding,
  outcome: 'cancelled' as const,
  stale: true,
  usageComplete: true,
};
const settled: SupersededReservationResult = {
  reservationId: 'reservation-1',
  status: 'settled',
  settlementId: 'settlement-1',
  action: 'settled',
};

function create(settle: () => Promise<SupersededReservationResult[]>) {
  return createSupersessionSettlement({ verify: async () => confirmation, settle });
}

describe('settlement receipt integrity', () => {
  it('keeps a valid empty receipt and valid already-closed receipt supported', async () => {
    const empty = create(async () => []);
    expect(await empty.supersede(binding)).toEqual({ kind: 'settled', reservations: [] });

    const closed: SupersededReservationResult = {
      reservationId: 'reservation-closed',
      status: 'released',
      settlementId: 'settlement-existing',
      action: 'already_closed',
    };
    const coordinator = create(async () => [closed]);
    expect(await coordinator.supersede(binding)).toEqual({
      kind: 'settled',
      reservations: [closed],
    });
  });

  it('leaves sparse, incomplete, duplicate, or unsupported receipts pending', async () => {
    const sparse = new Array<SupersededReservationResult>(1);
    const malformed = [
      sparse,
      [{ ...settled, reservationId: '' }],
      [{ ...settled, settlementId: null }],
      [{ ...settled, settlementId: '' }],
      [{ ...settled, action: 'unknown' }],
      [{ ...settled, action: 'settled', status: 'reserved' }],
      [{ ...settled, action: 'already_closed', status: 'reserved' }],
      [settled, { ...settled }],
      [{ ...settled, action: 'already_closed', settlementId: null }],
    ];
    for (const receipt of malformed) {
      const coordinator = create(async () => receipt as SupersededReservationResult[]);
      expect(await coordinator.supersede(binding)).toEqual({ kind: 'pending' });
    }
  });

  it('detaches cached results from adapter rows and every returned value', async () => {
    const adapterRow = { ...settled };
    const coordinator = create(async () => [adapterRow]);
    const first = await coordinator.supersede(binding);
    expect(first.kind).toBe('settled');
    if (first.kind !== 'settled') throw new Error('expected settled');
    first.reservations[0]!.reservationId = 'caller-mutated';
    adapterRow.reservationId = 'adapter-mutated';

    const second = await coordinator.retry(binding);
    expect(second).toEqual({ kind: 'settled', reservations: [settled] });
    if (second.kind === 'settled') second.reservations[0]!.status = 'caller-mutated';
    expect(await coordinator.retry(binding)).toEqual({ kind: 'settled', reservations: [settled] });
  });

  it('retries a pending receipt and coalesces concurrent successful retries', async () => {
    const settle = vi
      .fn<() => Promise<SupersededReservationResult[]>>()
      .mockResolvedValueOnce([{ ...settled, settlementId: null }])
      .mockImplementationOnce(async () => {
        await Promise.resolve();
        return [{ ...settled }];
      });
    const coordinator = create(settle);
    expect(await coordinator.supersede(binding)).toEqual({ kind: 'pending' });
    const [one, two] = await Promise.all([coordinator.retry(binding), coordinator.retry(binding)]);
    expect(one).toEqual({ kind: 'settled', reservations: [settled] });
    expect(two).toEqual({ kind: 'settled', reservations: [settled] });
    if (one.kind === 'settled' && two.kind === 'settled') {
      expect(one.reservations).not.toBe(two.reservations);
      one.reservations[0]!.reservationId = 'caller-mutated';
      expect(two.reservations).toEqual([settled]);
    }
    expect(settle).toHaveBeenCalledTimes(2);
  });
});
