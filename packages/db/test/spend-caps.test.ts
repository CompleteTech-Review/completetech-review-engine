import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { readSpendHeadroom } from '../src/spend-caps.js';

const row = {
  status: 'reserved',
  reservation_remaining_micros: '9007199254740991',
  run_remaining_micros: '0',
  daily_remaining_micros: null,
  monthly_remaining_micros: 1000,
};

function queries(rows: unknown[]) {
  return { query: vi.fn().mockResolvedValue({ rows }) };
}

describe('spend headroom row decoding', () => {
  it('refuses malformed tenant or reservation identifiers before querying', async () => {
    const db = queries([row]);
    for (const [tenant, reservation] of [
      ['invalid', randomUUID()],
      [randomUUID(), 'invalid'],
    ]) {
      await expect(readSpendHeadroom(db, tenant!, reservation!)).rejects.toThrow(
        'Invalid spend headroom request',
      );
    }
    expect(db.query).not.toHaveBeenCalled();
  });

  it('preserves safe integer boundaries, zero and unconfigured caps', async () => {
    const db = queries([row]);
    const tenant = randomUUID();
    const reservation = randomUUID();
    expect(await readSpendHeadroom(db, tenant, reservation)).toEqual({
      status: 'reserved',
      reservationRemainingMicros: Number.MAX_SAFE_INTEGER,
      runRemainingMicros: 0,
      dailyRemainingMicros: null,
      monthlyRemainingMicros: 1000,
    });
    expect(db.query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('spend_headroom'), [
      tenant,
      reservation,
    ]);
  });

  it.each(['9007199254740992', '-1', '', ' ', '1e3', '0x10', '1.0', '01', '1.5', NaN, Infinity])(
    'rejects noncanonical or inexact database micros %s',
    async (value) => {
      for (const field of [
        'reservation_remaining_micros',
        'run_remaining_micros',
        'daily_remaining_micros',
        'monthly_remaining_micros',
      ]) {
        await expect(
          readSpendHeadroom(queries([{ ...row, [field]: value }]), randomUUID(), randomUUID()),
        ).rejects.toThrow('Spend headroom is out of range');
      }
    },
  );

  it('requires exactly one complete row with a known reservation status', async () => {
    for (const rows of [
      [],
      [row, row],
      [{ ...row, status: 'unknown' }],
      [{ status: 'reserved' }],
    ]) {
      await expect(readSpendHeadroom(queries(rows), randomUUID(), randomUUID())).rejects.toThrow();
    }
    await expect(
      readSpendHeadroom(
        queries([{ ...row, reservation_remaining_micros: null }]),
        randomUUID(),
        randomUUID(),
      ),
    ).rejects.toThrow();
  });

  it('propagates database failure without manufacturing headroom', async () => {
    const failure = new Error('synthetic database failure');
    const db = { query: vi.fn().mockRejectedValue(failure) };
    await expect(readSpendHeadroom(db, randomUUID(), randomUUID())).rejects.toBe(failure);
  });
});
