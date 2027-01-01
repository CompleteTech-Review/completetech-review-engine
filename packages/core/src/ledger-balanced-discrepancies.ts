import { assessLedgerMismatch } from './ledger-mismatch-hold.js';
import { reconcileLedgerPostings, type LedgerLeg } from './ledger-postings.js';

export interface LedgerSnapshot {
  complete: boolean;
  entries: readonly unknown[];
}

export interface LedgerBalancedDiscrepancyInput {
  tenantId: string;
  ledger?: LedgerSnapshot | undefined;
  source?: LedgerSnapshot | undefined;
}

export type LedgerDiscrepancyKind =
  'source_only' | 'ledger_only' | 'account_substitution' | 'reversed_direction' | 'amount_drift';

export interface LedgerMovementSummary {
  debitAccount: string;
  creditAccount: string;
  units: bigint;
}

export interface LedgerMovementDiscrepancy {
  key: string;
  kinds: LedgerDiscrepancyKind[];
  ledger: LedgerMovementSummary | null;
  source: LedgerMovementSummary | null;
}

export type LedgerBalancedDiscrepancyResult =
  | { observation: 'unavailable'; discrepancies: [] }
  | { observation: 'clean'; discrepancies: [] }
  | { observation: 'mismatch'; discrepancies: LedgerMovementDiscrepancy[] };

function validSnapshot(snapshot: LedgerSnapshot | undefined, tenantId: string): boolean {
  return (
    snapshot?.complete === true &&
    Array.isArray(snapshot.entries) &&
    snapshot.entries.every(
      (entry: unknown) =>
        typeof entry === 'object' &&
        entry !== null &&
        'tenantId' in entry &&
        entry.tenantId === tenantId,
    ) &&
    reconcileLedgerPostings(snapshot.entries).length === 0
  );
}

function movements(entries: readonly unknown[]): Map<string, LedgerMovementSummary> {
  const groups = new Map<string, LedgerLeg[]>();
  for (const value of entries) {
    const leg = value as LedgerLeg;
    const legs = groups.get(leg.key) ?? [];
    legs.push(leg);
    groups.set(leg.key, legs);
  }
  const result = new Map<string, LedgerMovementSummary>();
  for (const [key, legs] of groups) {
    const debit = legs.find((leg) => leg.units < 0n)!;
    const credit = legs.find((leg) => leg.units > 0n)!;
    result.set(key, {
      debitAccount: debit.account,
      creditAccount: credit.account,
      units: credit.units,
    });
  }
  return result;
}

function compareMovement(
  key: string,
  ledger: LedgerMovementSummary | undefined,
  source: LedgerMovementSummary | undefined,
): LedgerMovementDiscrepancy | undefined {
  if (!ledger) return { key, kinds: ['source_only'], ledger: null, source: source! };
  if (!source) return { key, kinds: ['ledger_only'], ledger, source: null };
  const kinds: LedgerDiscrepancyKind[] = [];
  const reversed =
    ledger.debitAccount === source.creditAccount && ledger.creditAccount === source.debitAccount;
  if (reversed) kinds.push('reversed_direction');
  else if (
    ledger.debitAccount !== source.debitAccount ||
    ledger.creditAccount !== source.creditAccount
  )
    kinds.push('account_substitution');
  if (ledger.units !== source.units) kinds.push('amount_drift');
  return kinds.length ? { key, kinds, ledger, source } : undefined;
}

/** Explain valid, complete same-tenant snapshots without changing hold policy. */
export function explainLedgerBalancedDiscrepancies(
  input: LedgerBalancedDiscrepancyInput,
): LedgerBalancedDiscrepancyResult {
  const ledgerSnapshot = input.ledger;
  const sourceSnapshot = input.source;
  if (
    typeof input.tenantId !== 'string' ||
    !input.tenantId.trim() ||
    !ledgerSnapshot ||
    !sourceSnapshot ||
    !validSnapshot(ledgerSnapshot, input.tenantId) ||
    !validSnapshot(sourceSnapshot, input.tenantId)
  )
    return { observation: 'unavailable', discrepancies: [] };

  const decision = assessLedgerMismatch({ ...input, previousHold: false });
  if (decision.observation === 'unavailable')
    return { observation: 'unavailable', discrepancies: [] };

  const ledger = movements(ledgerSnapshot.entries);
  const source = movements(sourceSnapshot.entries);
  const keys = [...new Set([...ledger.keys(), ...source.keys()])].sort();
  const discrepancies = keys.flatMap((key) => {
    const difference = compareMovement(key, ledger.get(key), source.get(key));
    return difference ? [difference] : [];
  });
  return discrepancies.length
    ? { observation: 'mismatch', discrepancies }
    : { observation: 'clean', discrepancies: [] };
}
