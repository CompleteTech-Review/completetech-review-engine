import { readSpendHeadroom } from '@ctr/db';
import { describe, expect, it, vi } from 'vitest';
import {
  admitReservation,
  type PreflightEvidence,
  type PreflightRequest,
  type PreflightSelection,
} from '../src/reservation-preflight.js';

const fixedNow = 1_800_000_000_000;
const tenantId = '11111111-1111-4111-8111-111111111111';
const reservationId = '22222222-2222-4222-8222-222222222222';
const selection: PreflightSelection = {
  tenantId,
  connectionId: 'connection-1',
  connectionVersion: 1,
  providerId: 'mock',
  modelId: 'model-1',
  modelVersion: 1,
  modelAlias: 'model-alias',
  region: 'eu',
};
const request: PreflightRequest = { selection, operation: 'invoke', maxCostMicros: 100 };

type HeadroomRow = {
  status: string;
  reservation_remaining_micros: string | number;
  run_remaining_micros: string | number | null;
  daily_remaining_micros: string | number | null;
  monthly_remaining_micros: string | number | null;
};

const row = (overrides: Partial<HeadroomRow> = {}): HeadroomRow => ({
  status: 'reserved',
  reservation_remaining_micros: '100',
  run_remaining_micros: null,
  daily_remaining_micros: null,
  monthly_remaining_micros: null,
  ...overrides,
});

function setup(rows: HeadroomRow[]) {
  const query = vi.fn(
    async (_sql: string, _values?: unknown[]) => ({ rows: [rows.shift()!] }) as never,
  );
  const queries = { query };
  const readEvidence = vi.fn(async (): Promise<PreflightEvidence> => {
    const spend = await readSpendHeadroom(queries, tenantId, reservationId);
    const wrap = <T>(value: T) => ({
      selection: { ...selection },
      checkedAt: fixedNow - 10,
      validUntil: fixedNow + 10_000,
      value,
    });
    return {
      authorization: wrap(true),
      capabilities: wrap({ streaming: true, structuredOutput: true }),
      region: wrap(['eu']),
      spend: wrap(spend),
      health: wrap('healthy'),
    };
  });
  const reserve = vi.fn(async (_request: Readonly<PreflightRequest>) => 'synthetic-reservation');
  return { deps: { readEvidence, reserve }, query };
}

describe('reservation headroom replay', () => {
  it.each([
    ['reservation', { reservation_remaining_micros: '100' }],
    ['run', { reservation_remaining_micros: '200', run_remaining_micros: '100' }],
    ['daily', { reservation_remaining_micros: '200', daily_remaining_micros: '100' }],
    ['monthly', { reservation_remaining_micros: '200', monthly_remaining_micros: '100' }],
  ] as const)('allows equality and refuses one micro above the %s limit', async (_kind, cap) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const allowed = setup([row(cap)]);
      expect(await admitReservation(request, allowed.deps)).toEqual({
        allowed: true,
        reservation: 'synthetic-reservation',
      });
      expect(allowed.query).toHaveBeenCalledOnce();
      expect(allowed.query.mock.calls[0]?.[1]).toEqual([tenantId, reservationId]);
      expect(allowed.deps.reserve).toHaveBeenCalledOnce();

      const refused = setup([row(cap)]);
      expect(await admitReservation({ ...request, maxCostMicros: 101 }, refused.deps)).toEqual({
        allowed: false,
        reason: 'spend',
      });
      expect(refused.query).toHaveBeenCalledOnce();
      expect(refused.deps.reserve).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('allows an unset cap and denies a closed reservation without reserving', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const uncapped = setup([
        row({ reservation_remaining_micros: '150', run_remaining_micros: null }),
      ]);
      expect(await admitReservation(request, uncapped.deps)).toEqual({
        allowed: true,
        reservation: 'synthetic-reservation',
      });
      expect(uncapped.deps.reserve).toHaveBeenCalledOnce();

      const closed = setup([row({ status: 'settled' })]);
      expect(await admitReservation(request, closed.deps)).toEqual({
        allowed: false,
        reason: 'spend',
      });
      expect(closed.deps.reserve).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('fails closed on a database read error and reads updated headroom for the same selection', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const failed = setup([]);
      failed.query.mockRejectedValueOnce(new Error('private database detail'));
      expect(await admitReservation(request, failed.deps)).toEqual({
        allowed: false,
        reason: 'unavailable',
      });
      expect(failed.deps.reserve).not.toHaveBeenCalled();

      const replay = setup([
        row({ reservation_remaining_micros: '99' }),
        row({ reservation_remaining_micros: '100' }),
      ]);
      expect(await admitReservation(request, replay.deps)).toEqual({
        allowed: false,
        reason: 'spend',
      });
      expect(await admitReservation(request, replay.deps)).toEqual({
        allowed: true,
        reservation: 'synthetic-reservation',
      });
      expect(replay.query).toHaveBeenCalledTimes(2);
      expect(replay.deps.readEvidence).toHaveBeenCalledTimes(2);
      expect(replay.deps.reserve).toHaveBeenCalledOnce();
    } finally {
      clock.mockRestore();
    }
  });
});
