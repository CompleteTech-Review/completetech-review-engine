/** All quantities are integer ten-thousandths of a review unit. */
type RecordBase = {
  tenantId: string;
  accountId: string;
  billingMode: 'enterprise_invoice';
  id: string;
  /** UTC epoch milliseconds. */
  occurredAt: number;
  units: bigint;
};

export type InvoiceUsageRecord = RecordBase &
  ({ kind: 'usage' } | { kind: 'reservation'; status: 'open' | 'closed' } | { kind: 'quote' });

export interface InvoicePeriodInput {
  tenantId: string;
  accountId: string;
  billingMode: string;
  /** UTC epoch milliseconds; start inclusive, end exclusive. */
  period: { start: number; end: number };
  records: readonly InvoiceUsageRecord[];
}

/** Aggregate a complete, authorized and consistently scoped snapshot. */
export function invoicePeriodUsage(input: InvoicePeriodInput) {
  const { tenantId, accountId, billingMode, period, records } = input;
  if (
    typeof tenantId !== 'string' ||
    !tenantId.trim() ||
    typeof accountId !== 'string' ||
    !accountId.trim() ||
    billingMode !== 'enterprise_invoice' ||
    !period ||
    !Number.isSafeInteger(period.start) ||
    !Number.isSafeInteger(period.end) ||
    period.start >= period.end ||
    !Array.isArray(records)
  )
    throw new Error('Invalid invoice period input');

  const seen = new Map<string, Map<string, InvoiceUsageRecord>>();
  let committedUnits = 0n;
  let outstandingReservationUnits = 0n;
  let quotedEstimateUnits = 0n;
  for (const record of records) {
    if (
      !record ||
      record.tenantId !== tenantId ||
      record.accountId !== accountId ||
      record.billingMode !== billingMode ||
      typeof record.id !== 'string' ||
      !record.id.trim() ||
      !Number.isSafeInteger(record.occurredAt) ||
      typeof record.units !== 'bigint' ||
      record.units <= 0n ||
      (record.kind !== 'usage' && record.kind !== 'reservation' && record.kind !== 'quote') ||
      (record.kind === 'reservation' && record.status !== 'open' && record.status !== 'closed')
    )
      throw new Error('Invalid invoice usage record');
    let byId = seen.get(record.kind);
    if (!byId) {
      byId = new Map();
      seen.set(record.kind, byId);
    }
    const prior = byId.get(record.id);
    if (prior) {
      if (
        prior.occurredAt !== record.occurredAt ||
        prior.units !== record.units ||
        (prior.kind === 'reservation' &&
          record.kind === 'reservation' &&
          prior.status !== record.status)
      )
        throw new Error('Conflicting invoice usage record');
      continue;
    }
    byId.set(record.id, record);
    if (record.occurredAt < period.start || record.occurredAt >= period.end) continue;
    if (record.kind === 'usage') committedUnits += record.units;
    else if (record.kind === 'reservation' && record.status === 'open')
      outstandingReservationUnits += record.units;
    else if (record.kind === 'quote') quotedEstimateUnits += record.units;
  }
  return {
    tenantId,
    accountId,
    period: { start: period.start, end: period.end },
    committedUnits,
    outstandingReservationUnits,
    quotedEstimateUnits,
  };
}
