import { describe, expect, it } from 'vitest';
import { invoicePeriodUsage } from '../src/invoice-period-usage.js';
import {
  invoicePeriodUsagePartitions,
  type InvoicePeriodPartitionInput,
} from '../src/invoice-period-partition.js';

const scope = {
  tenantId: 'tenant',
  accountId: 'account',
  billingMode: 'enterprise_invoice',
} as const;
const periods = [
  { start: 100, end: 200 },
  { start: 200, end: 300 },
  { start: 300, end: 400 },
] as const;
const usage = (id: string, occurredAt: number, units: bigint = 1n) => ({
  ...scope,
  kind: 'usage' as const,
  id,
  occurredAt,
  units,
});
const reservation = (id: string, occurredAt: number, status: 'open' | 'closed', units: bigint) => ({
  ...scope,
  kind: 'reservation' as const,
  id,
  occurredAt,
  status,
  units,
});
const quote = (id: string, occurredAt: number, units: bigint) => ({
  ...scope,
  kind: 'quote' as const,
  id,
  occurredAt,
  units,
});
const calculate = (input: Partial<InvoicePeriodPartitionInput> = {}) =>
  invoicePeriodUsagePartitions({
    ...scope,
    periods,
    records: [],
    outOfWindow: 'reject',
    ...input,
  });

describe('invoice period partitions', () => {
  it('partitions half-open boundaries and preserves each total, including empty periods', () => {
    const records = [
      usage('at-start', 100, 2n),
      usage('at-boundary', 200, 3n),
      usage('at-last-start', 300, 5n),
      reservation('open', 199, 'open', 7n),
      reservation('closed', 200, 'closed', 11n),
      quote('estimate', 200, 13n),
    ];
    expect(calculate({ records })).toMatchObject([
      { committedUnits: 2n, outstandingReservationUnits: 7n, quotedEstimateUnits: 0n },
      { committedUnits: 3n, outstandingReservationUnits: 0n, quotedEstimateUnits: 13n },
      { committedUnits: 5n, outstandingReservationUnits: 0n, quotedEstimateUnits: 0n },
    ]);
  });

  it('requires ordered contiguous, nonoverlapping periods and explicit out-of-window behavior', () => {
    expect(() => calculate({ periods: [] })).toThrow();
    expect(() =>
      calculate({
        periods: [
          { start: 100, end: 200 },
          { start: 199, end: 300 },
        ],
      }),
    ).toThrow();
    expect(() =>
      calculate({
        periods: [
          { start: 100, end: 200 },
          { start: 201, end: 300 },
        ],
      }),
    ).toThrow();
    expect(() => calculate({ records: [usage('outside', 99)] })).toThrow();
    expect(calculate({ records: [usage('outside', 400)], outOfWindow: 'ignore' })).toHaveLength(3);
    expect(() => calculate({ outOfWindow: 'maybe' as 'reject' })).toThrow();
  });

  it('validates one scope and duplicate identities across the complete snapshot', () => {
    expect(() =>
      calculate({ records: [{ ...usage('wrong', 200), accountId: 'other' }] }),
    ).toThrow();
    expect(() => calculate({ records: [usage('same', 100), usage('same', 200)] })).toThrow();
    expect(() =>
      calculate({
        records: [reservation('same', 100, 'open', 1n), reservation('same', 200, 'closed', 1n)],
      }),
    ).toThrow();
    const replayed = calculate({ records: [usage('replay', 200, 9n), usage('replay', 200, 9n)] });
    expect(replayed[1]?.committedUnits).toBe(9n);
  });

  it('supports large bigint totals and agrees with the existing whole-window calculation', () => {
    const huge = 10n ** 80n;
    const records = [
      usage('a', 100, huge),
      usage('b', 200, huge + 1n),
      reservation('r', 250, 'open', huge + 2n),
      reservation('closed', 300, 'closed', huge + 3n),
      quote('q', 399, huge + 4n),
    ];
    const partitioned = calculate({ records });
    const combined = partitioned.reduce(
      (sum, period) => ({
        committedUnits: sum.committedUnits + period.committedUnits,
        outstandingReservationUnits:
          sum.outstandingReservationUnits + period.outstandingReservationUnits,
        quotedEstimateUnits: sum.quotedEstimateUnits + period.quotedEstimateUnits,
      }),
      { committedUnits: 0n, outstandingReservationUnits: 0n, quotedEstimateUnits: 0n },
    );
    const wholeWindow = invoicePeriodUsage({ ...scope, period: { start: 100, end: 400 }, records });
    expect(combined).toEqual({
      committedUnits: wholeWindow.committedUnits,
      outstandingReservationUnits: wholeWindow.outstandingReservationUnits,
      quotedEstimateUnits: wholeWindow.quotedEstimateUnits,
    });
    expect(combined).toEqual({
      committedUnits: huge * 2n + 1n,
      outstandingReservationUnits: huge + 2n,
      quotedEstimateUnits: huge + 4n,
    });
  });
});
