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

function capture(snapshot: LedgerSnapshot | undefined, tenantId: string): LedgerLeg[] | undefined {
  if (snapshot === undefined || snapshot.complete !== true || !Array.isArray(snapshot.entries))
    return undefined;
  const entries = snapshot.entries;
  const length = entries.length;
  if (!Number.isSafeInteger(length) || length < 0) return undefined;
  const rows: LedgerLeg[] = [];
  for (let index = 0; index < length; index += 1) {
    if (!Object.hasOwn(entries, index)) return undefined;
    const value: unknown = entries[index];
    if (typeof value !== 'object' || value === null) return undefined;
    const row = value as Record<string, unknown>;
    const rowTenantId = row.tenantId;
    const key = row.key;
    const account = row.account;
    const units = row.units;
    if (rowTenantId !== tenantId) return undefined;
    rows.push({
      tenantId: rowTenantId,
      key: key as string,
      account: account as string,
      units: units as bigint,
    });
  }
  return rows;
}

function canonical(entries: readonly LedgerLeg[]): string[] {
  return entries
    .map(({ tenantId, key, account, units }) =>
      JSON.stringify([tenantId, key, account, units.toString()]),
    )
    .sort();
}

/** Pure recommendation; callers must establish provenance, completeness and scope. */
export function assessLedgerMismatch(input: LedgerMismatchInput): LedgerMismatchDecision {
  try {
    const tenantId = input.tenantId;
    if (typeof tenantId !== 'string' || !tenantId.trim()) return { ...unavailable };
    const ledger = capture(input.ledger, tenantId);
    if (!ledger) return { ...unavailable };
    if (reconcileLedgerPostings(ledger).length) return { ...mismatch };
    const source = capture(input.source, tenantId);
    if (!source || reconcileLedgerPostings(source).length) return { ...unavailable };
    const ledgerLegs = canonical(ledger);
    const sourceLegs = canonical(source);
    if (
      ledgerLegs.length !== sourceLegs.length ||
      ledgerLegs.some((leg, index) => leg !== sourceLegs[index])
    )
      return { ...mismatch };
    return { observation: 'clean', hold: false, alert: null };
  } catch {
    return { ...unavailable };
  }
}
