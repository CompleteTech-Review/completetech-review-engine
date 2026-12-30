import {
  compareLedgerReplay,
  createLedgerPosting,
  type LedgerLeg,
  type LedgerMovement,
} from './ledger-postings.js';

export interface LedgerMovementScope {
  tenantId: string;
  key: string;
}

/** The implementation must atomically insert the complete pair or read the retained pair. */
export interface LedgerMovementStore {
  insertOrReadPair(
    scope: LedgerMovementScope,
    requested: readonly [LedgerLeg, LedgerLeg],
  ): Promise<{ kind: 'inserted' | 'retained'; legs: readonly LedgerLeg[] }>;
}

export interface LedgerMovementCommit {
  status: 'posted' | 'replayed';
  legs: readonly [LedgerLeg, LedgerLeg];
}

/** Post one balanced movement or accept its exact, tenant-scoped replay. */
export async function commitLedgerMovement(
  store: LedgerMovementStore,
  requested: LedgerMovement,
): Promise<LedgerMovementCommit> {
  // Snapshot all caller-owned fields before invoking or awaiting the store.
  const movement: LedgerMovement = {
    tenantId: requested.tenantId,
    key: requested.key,
    debitAccount: requested.debitAccount,
    creditAccount: requested.creditAccount,
    units: requested.units,
  };
  const requestedPair = createLedgerPosting(movement);
  const result = await store.insertOrReadPair(
    { tenantId: movement.tenantId, key: movement.key },
    requestedPair,
  );
  if (
    !result ||
    (result.kind !== 'inserted' && result.kind !== 'retained') ||
    !compareLedgerReplay(movement, result.legs)
  )
    throw new Error('Ledger store returned a mismatched movement pair');

  const legs = result.legs.map((leg) => ({ ...leg })) as [LedgerLeg, LedgerLeg];
  return { status: result.kind === 'inserted' ? 'posted' : 'replayed', legs };
}
