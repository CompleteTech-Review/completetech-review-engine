import { reconcileLedgerPostings, type LedgerLeg } from './ledger-postings.js';

export interface LedgerSnapshot {
  complete: boolean;
  entries: readonly unknown[];
}

export interface LedgerMismatchInput {
  tenantId: string;
  ledger?: LedgerSnapshot | undefined;
  source?: LedgerSnapshot | undefined;
  previousHold: boolean;
}

export interface LedgerMismatchDecision {
  observation: 'clean' | 'mismatch' | 'unavailable';
  hold: boolean;
  alert: { code: 'ledger_mismatch' | 'ledger_unavailable' } | null;
}

const unavailable: LedgerMismatchDecision = {
  observation: 'unavailable',
  hold: true,
  alert: { code: 'ledger_unavailable' },
};
const mismatch: LedgerMismatchDecision = {
  observation: 'mismatch',
  hold: true,
  alert: { code: 'ledger_mismatch' },
};

function scoped(
  snapshot: LedgerSnapshot | undefined,
  tenantId: string,
): snapshot is LedgerSnapshot {
  return (
    snapshot?.complete === true &&
    Array.isArray(snapshot.entries) &&
    snapshot.entries.every(
      (entry: unknown) =>
        typeof entry === 'object' &&
        entry !== null &&
        'tenantId' in entry &&
        entry.tenantId === tenantId,
    )
  );
}

function canonical(entries: readonly unknown[]): string[] {
  return (entries as readonly LedgerLeg[])
    .map(({ tenantId, key, account, units }) =>
      JSON.stringify([tenantId, key, account, units.toString()]),
    )
    .sort();
}

/** Pure recommendation; callers must establish provenance, completeness and scope. */
export function assessLedgerMismatch(input: LedgerMismatchInput): LedgerMismatchDecision {
  if (
    typeof input.tenantId !== 'string' ||
    !input.tenantId.trim() ||
    !scoped(input.ledger, input.tenantId)
  )
    return { ...unavailable, alert: { code: 'ledger_unavailable' } };
  if (reconcileLedgerPostings(input.ledger.entries).length)
    return { ...mismatch, alert: { code: 'ledger_mismatch' } };
  if (!scoped(input.source, input.tenantId) || reconcileLedgerPostings(input.source.entries).length)
    return { ...unavailable, alert: { code: 'ledger_unavailable' } };
  const ledger = canonical(input.ledger.entries);
  const source = canonical(input.source.entries);
  if (ledger.length !== source.length || ledger.some((leg, index) => leg !== source[index]))
    return { ...mismatch, alert: { code: 'ledger_mismatch' } };
  return { observation: 'clean', hold: false, alert: null };
}
