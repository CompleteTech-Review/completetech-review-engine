import {
  invoicePeriodUsage,
  type InvoicePeriodInput,
  type InvoiceUsageRecord,
} from './invoice-period-usage.js';

export interface InvoicePeriodPartitionInput {
  tenantId: string;
  accountId: string;
  billingMode: string;
  /** Caller-supplied periods in chronological order, with no gaps or overlaps. */
  periods: readonly InvoicePeriodInput['period'][];
  /** One complete snapshot already authorized for the supplied account scope. */
  records: readonly InvoiceUsageRecord[];
  /** Decide whether valid records outside the full period range are ignored or rejected. */
  outOfWindow: 'ignore' | 'reject';
}

/** Partition one authorized enterprise snapshot into adjacent half-open invoice periods. */
export function invoicePeriodUsagePartitions(input: InvoicePeriodPartitionInput) {
  const { tenantId, accountId, billingMode, periods, records, outOfWindow } = input;
  if (
    typeof tenantId !== 'string' ||
    !tenantId.trim() ||
    typeof accountId !== 'string' ||
    !accountId.trim() ||
    billingMode !== 'enterprise_invoice' ||
    !Array.isArray(periods) ||
    periods.length === 0 ||
    !Array.isArray(records) ||
    (outOfWindow !== 'ignore' && outOfWindow !== 'reject')
  )
    throw new Error('Invalid invoice period partition input');

  for (let index = 0; index < periods.length; index += 1) {
    const period = periods[index];
    if (
      !period ||
      !Number.isSafeInteger(period.start) ||
      !Number.isSafeInteger(period.end) ||
      period.start >= period.end ||
      (index > 0 && periods[index - 1].end !== period.start)
    )
      throw new Error('Invoice periods must be valid, ordered and contiguous');
  }

  const first = periods[0];
  const last = periods[periods.length - 1];
  // Run the existing validator over the full covered range first. This checks scope,
  // record validity and duplicate identities globally, before records are partitioned.
  invoicePeriodUsage({
    tenantId,
    accountId,
    billingMode,
    period: { start: first.start, end: last.end },
    records,
  });
  if (
    outOfWindow === 'reject' &&
    records.some((record) => record.occurredAt < first.start || record.occurredAt >= last.end)
  )
    throw new Error('Invoice usage record outside supplied periods');

  return periods.map((period) =>
    invoicePeriodUsage({
      tenantId,
      accountId,
      billingMode,
      period,
      records,
    }),
  );
}
