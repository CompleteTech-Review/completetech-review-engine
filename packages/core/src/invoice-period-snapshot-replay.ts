import {
  invoicePeriodUsage,
  type InvoicePeriodInput,
  type InvoiceUsageRecord,
} from './invoice-period-usage.js';
import { compareCodepoints } from './ordering.js';

export type InvoicePeriodUsageReport = ReturnType<typeof invoicePeriodUsage>;
export type InvoiceUsageRecordKind = InvoiceUsageRecord['kind'];
export type InvoiceUsageRecordForKind<K extends InvoiceUsageRecordKind> = Extract<
  InvoiceUsageRecord,
  { kind: K }
>;

export type ContributionChangeKind = 'added' | 'removed' | 'changed';

export type ContributionDifferenceReason =
  | 'record_added'
  | 'record_removed'
  | 'entered_period'
  | 'left_period'
  | 'reservation_closed'
  | 'reservation_reopened'
  | 'reservation_closed_and_left_period'
  | 'reservation_reopened_and_entered_period'
  | 'units_changed'
  | 'occurred_at_changed'
  | 'units_and_occurred_at_changed';

export interface InvoicePeriodContributionDifference<
  K extends InvoiceUsageRecordKind = InvoiceUsageRecordKind,
> {
  readonly kind: K;
  readonly id: string;
  readonly change: ContributionChangeKind;
  readonly reason: ContributionDifferenceReason;
  readonly beforeUnits: bigint;
  readonly afterUnits: bigint;
  readonly deltaUnits: bigint;
  readonly beforeRecord: InvoiceUsageRecordForKind<K> | null;
  readonly afterRecord: InvoiceUsageRecordForKind<K> | null;
}

export interface InvoicePeriodBucketReconciliation<K extends InvoiceUsageRecordKind> {
  readonly kind: K;
  readonly beforeUnits: bigint;
  readonly afterUnits: bigint;
  readonly deltaUnits: bigint;
  readonly added: readonly InvoicePeriodContributionDifference<K>[];
  readonly removed: readonly InvoicePeriodContributionDifference<K>[];
  readonly changed: readonly InvoicePeriodContributionDifference<K>[];
}

export interface InvoicePeriodSnapshotReplayInput {
  readonly before: InvoicePeriodInput;
  readonly after: InvoicePeriodInput;
}

export interface InvoicePeriodSnapshotReplay {
  readonly tenantId: string;
  readonly accountId: string;
  readonly billingMode: 'enterprise_invoice';
  readonly period: { readonly start: number; readonly end: number };
  readonly before: InvoicePeriodUsageReport;
  readonly after: InvoicePeriodUsageReport;
  readonly committedUsage: InvoicePeriodBucketReconciliation<'usage'>;
  readonly outstandingReservations: InvoicePeriodBucketReconciliation<'reservation'>;
  readonly quotedEstimates: InvoicePeriodBucketReconciliation<'quote'>;
}

interface PeriodRange {
  readonly start: number;
  readonly end: number;
}

function detachRecord(value: unknown): InvoiceUsageRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid invoice usage record');
  }
  const raw = value as Record<string, unknown>;
  const tenantId = raw.tenantId as string;
  const accountId = raw.accountId as string;
  const billingMode = raw.billingMode as 'enterprise_invoice';
  const kind = raw.kind;
  const id = raw.id as string;
  const occurredAt = raw.occurredAt as number;
  const units = raw.units as bigint;

  if (kind === 'usage') {
    return { tenantId, accountId, billingMode, kind: 'usage', id, occurredAt, units };
  }
  if (kind === 'quote') {
    return { tenantId, accountId, billingMode, kind: 'quote', id, occurredAt, units };
  }
  if (kind === 'reservation') {
    const status = raw.status as 'open' | 'closed';
    return { tenantId, accountId, billingMode, kind: 'reservation', id, occurredAt, units, status };
  }
  throw new Error('Invalid invoice usage record');
}

function detachSnapshot(value: unknown): InvoicePeriodInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid invoice period input');
  }
  const raw = value as Record<string, unknown>;
  const tenantId = raw.tenantId;
  const accountId = raw.accountId;
  const billingMode = raw.billingMode;
  const rawPeriod = raw.period;
  const rawRecords = raw.records;

  if (
    typeof tenantId !== 'string' ||
    !tenantId.trim() ||
    typeof accountId !== 'string' ||
    !accountId.trim() ||
    billingMode !== 'enterprise_invoice' ||
    typeof rawPeriod !== 'object' ||
    rawPeriod === null ||
    Array.isArray(rawPeriod) ||
    !Array.isArray(rawRecords)
  ) {
    throw new Error('Invalid invoice period input');
  }

  const start = (rawPeriod as Record<string, unknown>).start;
  const end = (rawPeriod as Record<string, unknown>).end;
  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start >= end
  ) {
    throw new Error('Invalid invoice period input');
  }

  const records: InvoiceUsageRecord[] = [];
  for (let index = 0; index < rawRecords.length; index += 1) {
    if (!Object.hasOwn(rawRecords, index)) {
      throw new Error('Invalid invoice usage record');
    }
    records.push(detachRecord(rawRecords[index]));
  }

  return {
    tenantId,
    accountId,
    billingMode,
    period: { start, end },
    records,
  };
}

function indexRecordsByKind(records: readonly InvoiceUsageRecord[]) {
  const usage = new Map<string, InvoiceUsageRecordForKind<'usage'>>();
  const reservation = new Map<string, InvoiceUsageRecordForKind<'reservation'>>();
  const quote = new Map<string, InvoiceUsageRecordForKind<'quote'>>();

  for (const record of records) {
    if (record.kind === 'usage') {
      if (!usage.has(record.id)) usage.set(record.id, record);
    } else if (record.kind === 'reservation') {
      if (!reservation.has(record.id)) reservation.set(record.id, record);
    } else {
      if (!quote.has(record.id)) quote.set(record.id, record);
    }
  }

  return { usage, reservation, quote };
}

function isInPeriod(record: InvoiceUsageRecord, period: PeriodRange): boolean {
  return record.occurredAt >= period.start && record.occurredAt < period.end;
}

function isClosedReservation(record: InvoiceUsageRecord): boolean {
  return record.kind === 'reservation' && record.status === 'closed';
}

function contributionUnits(record: InvoiceUsageRecord | null, inPeriod: boolean): bigint {
  if (record === null || !inPeriod) return 0n;
  if (record.kind === 'reservation') {
    return record.status === 'open' ? record.units : 0n;
  }
  return record.units;
}

function cloneRecord<K extends InvoiceUsageRecordKind>(
  record: InvoiceUsageRecordForKind<K> | null,
): InvoiceUsageRecordForKind<K> | null {
  return record === null ? null : ({ ...record } as InvoiceUsageRecordForKind<K>);
}

function reconcileBucket<K extends InvoiceUsageRecordKind>(
  kind: K,
  beforeRecords: ReadonlyMap<string, InvoiceUsageRecordForKind<K>>,
  afterRecords: ReadonlyMap<string, InvoiceUsageRecordForKind<K>>,
  period: PeriodRange,
  beforeTotal: bigint,
  afterTotal: bigint,
): InvoicePeriodBucketReconciliation<K> {
  const ids = new Set<string>();
  for (const id of beforeRecords.keys()) ids.add(id);
  for (const id of afterRecords.keys()) ids.add(id);
  const sortedIds = [...ids].sort(compareCodepoints);

  const added: InvoicePeriodContributionDifference<K>[] = [];
  const removed: InvoicePeriodContributionDifference<K>[] = [];
  const changed: InvoicePeriodContributionDifference<K>[] = [];
  let explainedDelta = 0n;

  for (const id of sortedIds) {
    const beforeRecord = beforeRecords.get(id) ?? null;
    const afterRecord = afterRecords.get(id) ?? null;
    const beforeInPeriod = beforeRecord !== null && isInPeriod(beforeRecord, period);
    const afterInPeriod = afterRecord !== null && isInPeriod(afterRecord, period);
    const beforeUnits = contributionUnits(beforeRecord, beforeInPeriod);
    const afterUnits = contributionUnits(afterRecord, afterInPeriod);

    if (beforeUnits === 0n && afterUnits === 0n) continue;

    const deltaUnits = afterUnits - beforeUnits;

    if (beforeUnits === 0n && afterUnits > 0n) {
      let reason: ContributionDifferenceReason;
      if (beforeRecord === null) {
        reason = 'record_added';
      } else if (beforeInPeriod) {
        reason = 'reservation_reopened';
      } else if (isClosedReservation(beforeRecord)) {
        reason = 'reservation_reopened_and_entered_period';
      } else {
        reason = 'entered_period';
      }
      added.push({
        kind,
        id,
        change: 'added',
        reason,
        beforeUnits,
        afterUnits,
        deltaUnits,
        beforeRecord: cloneRecord(beforeRecord),
        afterRecord: cloneRecord(afterRecord),
      });
      explainedDelta += deltaUnits;
      continue;
    }

    if (beforeUnits > 0n && afterUnits === 0n) {
      let reason: ContributionDifferenceReason;
      if (afterRecord === null) {
        reason = 'record_removed';
      } else if (afterInPeriod) {
        reason = 'reservation_closed';
      } else if (isClosedReservation(afterRecord)) {
        reason = 'reservation_closed_and_left_period';
      } else {
        reason = 'left_period';
      }
      removed.push({
        kind,
        id,
        change: 'removed',
        reason,
        beforeUnits,
        afterUnits,
        deltaUnits,
        beforeRecord: cloneRecord(beforeRecord),
        afterRecord: cloneRecord(afterRecord),
      });
      explainedDelta += deltaUnits;
      continue;
    }

    const unitsChanged = beforeUnits !== afterUnits;
    const occurredAtChanged =
      beforeRecord !== null &&
      afterRecord !== null &&
      beforeRecord.occurredAt !== afterRecord.occurredAt;
    if (!unitsChanged && !occurredAtChanged) continue;

    const reason: ContributionDifferenceReason =
      unitsChanged && occurredAtChanged
        ? 'units_and_occurred_at_changed'
        : unitsChanged
          ? 'units_changed'
          : 'occurred_at_changed';
    changed.push({
      kind,
      id,
      change: 'changed',
      reason,
      beforeUnits,
      afterUnits,
      deltaUnits,
      beforeRecord: cloneRecord(beforeRecord),
      afterRecord: cloneRecord(afterRecord),
    });
    explainedDelta += deltaUnits;
  }

  const deltaUnits = afterTotal - beforeTotal;
  if (explainedDelta !== deltaUnits) {
    throw new Error('Invoice period snapshot reconciliation mismatch');
  }

  return {
    kind,
    beforeUnits: beforeTotal,
    afterUnits: afterTotal,
    deltaUnits,
    added,
    removed,
    changed,
  };
}

/**
 * Reconcile two complete, caller-supplied `invoicePeriodUsage` snapshots for the
 * same tenant, account and half-open UTC period without treating differences as charges.
 */
export function reconcileInvoicePeriodSnapshots(
  input: InvoicePeriodSnapshotReplayInput,
): InvoicePeriodSnapshotReplay {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('Invalid invoice period snapshot replay input');
  }

  const beforeSnapshot = detachSnapshot((input as { before?: unknown }).before);
  const afterSnapshot = detachSnapshot((input as { after?: unknown }).after);

  const beforeReport = invoicePeriodUsage(beforeSnapshot);
  const afterReport = invoicePeriodUsage(afterSnapshot);

  if (
    beforeReport.tenantId !== afterReport.tenantId ||
    beforeReport.accountId !== afterReport.accountId
  ) {
    throw new Error('Mismatched invoice period snapshot scope');
  }
  if (
    beforeReport.period.start !== afterReport.period.start ||
    beforeReport.period.end !== afterReport.period.end
  ) {
    throw new Error('Mismatched invoice period snapshot period');
  }

  const period: PeriodRange = {
    start: beforeReport.period.start,
    end: beforeReport.period.end,
  };

  const beforeIndex = indexRecordsByKind(beforeSnapshot.records);
  const afterIndex = indexRecordsByKind(afterSnapshot.records);

  return {
    tenantId: beforeReport.tenantId,
    accountId: beforeReport.accountId,
    billingMode: 'enterprise_invoice',
    period,
    before: beforeReport,
    after: afterReport,
    committedUsage: reconcileBucket(
      'usage',
      beforeIndex.usage,
      afterIndex.usage,
      period,
      beforeReport.committedUnits,
      afterReport.committedUnits,
    ),
    outstandingReservations: reconcileBucket(
      'reservation',
      beforeIndex.reservation,
      afterIndex.reservation,
      period,
      beforeReport.outstandingReservationUnits,
      afterReport.outstandingReservationUnits,
    ),
    quotedEstimates: reconcileBucket(
      'quote',
      beforeIndex.quote,
      afterIndex.quote,
      period,
      beforeReport.quotedEstimateUnits,
      afterReport.quotedEstimateUnits,
    ),
  };
}
