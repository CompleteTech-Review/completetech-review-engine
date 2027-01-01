import {
  compareLedgerReplay,
  createLedgerPosting,
  type LedgerLeg,
  type LedgerMovement,
} from './ledger-postings.js';

export interface RefundReversalRecord {
  readonly tenantId: string;
  readonly refundId: string;
  readonly transportId: string;
  readonly originalMovementKey: string;
  readonly units: bigint;
}

export interface RefundMovementReplayInput {
  readonly verified: boolean;
  readonly historyComplete: boolean;
  readonly tenantId: string;
  readonly originalMovement: LedgerMovement | null;
  readonly originalPosting: readonly LedgerLeg[] | null;
  readonly refundId: string;
  readonly transportId: string;
  readonly units: bigint;
  readonly priorReversals: readonly RefundReversalRecord[];
}

export type RefundMovementReplayResult =
  | {
      readonly status: 'posted';
      readonly movement: LedgerMovement;
      readonly legs: readonly LedgerLeg[];
    }
  | { readonly status: 'replayed'; readonly movement: LedgerMovement }
  | { readonly status: 'conflict'; readonly reason: string }
  | { readonly status: 'deferred'; readonly reason: 'original_movement_missing' };

/** Calculate an internal, tenant-scoped reversal against a verified posted movement. */
export function calculateRefundMovementReplay(
  input: RefundMovementReplayInput,
): RefundMovementReplayResult {
  const { tenantId, refundId, transportId, units, originalMovement } = input;
  if (!input.verified) return { status: 'conflict', reason: 'reversal_not_verified' };
  if (!input.historyComplete) return { status: 'conflict', reason: 'reversal_history_incomplete' };
  if (!tenantId.trim() || !refundId.trim() || !transportId.trim() || units <= 0n)
    return { status: 'conflict', reason: 'invalid_refund_identity_or_units' };
  if (!originalMovement) return { status: 'deferred', reason: 'original_movement_missing' };
  if (originalMovement.tenantId !== tenantId)
    return { status: 'conflict', reason: 'original_movement_tenant_mismatch' };
  if (!input.originalPosting || !compareLedgerReplay(originalMovement, input.originalPosting))
    return { status: 'conflict', reason: 'original_movement_not_posted_as_supplied' };

  const identityRecord = input.priorReversals.find(
    (record) => record.tenantId === tenantId && record.refundId === refundId,
  );
  const transportRecord = input.priorReversals.find(
    (record) => record.tenantId === tenantId && record.transportId === transportId,
  );
  if (identityRecord) {
    if (
      identityRecord.transportId === transportId &&
      identityRecord.originalMovementKey === originalMovement.key &&
      identityRecord.units === units
    )
      return {
        status: 'replayed',
        movement: reversalMovement(tenantId, refundId, originalMovement, units),
      };
    // The refund identity is authoritative across transport redelivery IDs.
    if (
      identityRecord.originalMovementKey === originalMovement.key &&
      identityRecord.units === units
    )
      return {
        status: 'replayed',
        movement: reversalMovement(tenantId, refundId, originalMovement, units),
      };
    return { status: 'conflict', reason: 'refund_identity_claim_conflict' };
  }
  if (transportRecord) return { status: 'conflict', reason: 'transport_identity_claim_conflict' };

  let reversedUnits = 0n;
  const seenRefunds = new Map<string, RefundReversalRecord>();
  for (const record of input.priorReversals) {
    if (
      !record.tenantId.trim() ||
      !record.refundId.trim() ||
      !record.transportId.trim() ||
      !record.originalMovementKey.trim() ||
      record.units <= 0n
    )
      return { status: 'conflict', reason: 'malformed_reversal_history' };
    if (record.tenantId !== tenantId || record.originalMovementKey !== originalMovement.key)
      continue;
    const prior = seenRefunds.get(record.refundId);
    if (prior) {
      if (
        prior.units !== record.units ||
        prior.originalMovementKey !== record.originalMovementKey ||
        prior.transportId !== record.transportId
      )
        return { status: 'conflict', reason: 'reversal_history_identity_conflict' };
      continue;
    }
    if (
      input.priorReversals.some(
        (other) =>
          other !== record &&
          other.tenantId === tenantId &&
          other.transportId === record.transportId,
      )
    )
      return { status: 'conflict', reason: 'reversal_history_transport_conflict' };
    seenRefunds.set(record.refundId, record);
    reversedUnits += record.units;
  }
  if (units + reversedUnits > originalMovement.units)
    return { status: 'conflict', reason: 'reversal_exceeds_original_units' };

  const movement = reversalMovement(tenantId, refundId, originalMovement, units);
  return { status: 'posted', movement, legs: createLedgerPosting(movement) };
}

function reversalMovement(
  tenantId: string,
  refundId: string,
  original: LedgerMovement,
  units: bigint,
): LedgerMovement {
  return {
    tenantId,
    key: `refund:${refundId}`,
    debitAccount: original.creditAccount,
    creditAccount: original.debitAccount,
    units,
  };
}
