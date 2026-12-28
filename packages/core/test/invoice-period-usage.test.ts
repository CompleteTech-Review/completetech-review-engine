import { describe, expect, it } from 'vitest';
import { invoicePeriodUsage, type InvoiceUsageRecord } from '../src/invoice-period-usage.js';

const scope = {
  tenantId: 'tenant',
  accountId: 'account',
  billingMode: 'enterprise_invoice',
} as const;
const period = { start: 100, end: 200 };
const event = (id: string, occurredAt: number, units = 10000n): InvoiceUsageRecord => ({
  ...scope,
  kind: 'usage',
  id,
  occurredAt,
  units,
});
const reservation: InvoiceUsageRecord = {
  ...scope,
  kind: 'reservation',
  id: 'r',
  occurredAt: 150,
  units: 20000n,
  status: 'open',
};
const quote: InvoiceUsageRecord = {
  ...scope,
  kind: 'quote',
  id: 'q',
  occurredAt: 150,
  units: 30000n,
};
const report = (records: readonly InvoiceUsageRecord[], range = period) =>
  invoicePeriodUsage({ ...scope, period: range, records });

describe('invoice period usage', () => {
  it('uses half-open adjacent periods and separates committed, open and estimated units', () => {
    const records: InvoiceUsageRecord[] = [
      event('before', 99),
      event('start', 100),
      event('end', 200),
      reservation,
      quote,
      { ...reservation, id: 'closed', status: 'closed' },
    ];
    expect(report(records)).toEqual({
      tenantId: 'tenant',
      accountId: 'account',
      period,
      committedUnits: 10000n,
      outstandingReservationUnits: 20000n,
      quotedEstimateUnits: 30000n,
    });
    expect(report(records, { start: 200, end: 300 }).committedUnits).toBe(10000n);
    expect(report(records, { start: 300, end: 400 })).toEqual({
      tenantId: 'tenant',
      accountId: 'account',
      period: { start: 300, end: 400 },
      committedUnits: 0n,
      outstandingReservationUnits: 0n,
      quotedEstimateUnits: 0n,
    });
  });

  it('counts identical replays once and rejects conflicts even outside the period', () => {
    expect(
      report([event('a', 100), event('a', 100), reservation, reservation, quote, quote]),
    ).toMatchObject({
      committedUnits: 10000n,
      outstandingReservationUnits: 20000n,
      quotedEstimateUnits: 30000n,
    });
    expect(() => report([event('a', 100), event('a', 300)])).toThrow();
    expect(() => report([reservation, { ...reservation, status: 'closed' }])).toThrow();
    expect(() => report([quote, { ...quote, units: 1n }])).toThrow();
    expect(report([event('q', 150), quote]).committedUnits).toBe(10000n);
  });

  it('rejects wrong mode, mixed accounts and tenants without mutating input', () => {
    const records = [event('a', 150), { ...event('b', 150), accountId: 'other' }];
    const original = structuredClone(records);
    expect(() => report(records)).toThrow();
    expect(records).toEqual(original);
    expect(() => report([{ ...event('a', 150), tenantId: 'other' }])).toThrow();
    expect(() =>
      report([{ ...event('a', 150), billingMode: 'disabled' } as unknown as InvoiceUsageRecord]),
    ).toThrow();
    expect(() =>
      invoicePeriodUsage({ ...scope, billingMode: 'invoice', period, records: [] }),
    ).toThrow();
  });

  it('rejects invalid boundaries and malformed records', () => {
    for (const range of [
      { start: 100, end: 100 },
      { start: 200, end: 100 },
      { start: NaN, end: 200 },
      { start: 0.5, end: 200 },
    ])
      expect(() => report([], range)).toThrow();
    for (const invalid of [
      { ...event('a', 100), units: 0n },
      { ...event('a', 100), units: -1n },
      { ...event('a', 100), units: 1 },
      { ...event('a', 100), id: ' ' },
      { ...event('a', 100), occurredAt: Infinity },
      { ...reservation, status: 'unknown' },
      { ...quote, kind: 'unknown' },
    ])
      expect(() => report([invalid as InvoiceUsageRecord])).toThrow();
  });
});
