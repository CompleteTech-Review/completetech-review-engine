import { assessLedgerMismatch, type LedgerMismatchDecision } from './ledger-mismatch-hold.js';

export interface LedgerPage {
  tenantId: string;
  snapshotId: string;
  entries: readonly unknown[];
  nextCursor: string | null;
}

export type LedgerPageReader = (cursor: string | null) => Promise<LedgerPage | undefined>;

export interface CollectLedgerMismatchInput {
  tenantId: string;
  snapshotId: string;
  ledgerReader: LedgerPageReader;
  sourceReader: LedgerPageReader;
  previousHold: boolean;
}

export interface LedgerSnapshotPageLimits {
  maxPagesPerStream?: number;
  maxEntriesPerStream?: number;
}

const MAX_PAGES = 500;
const MAX_ENTRIES = 100_000;
const DEFAULT_PAGES = 100;
const DEFAULT_ENTRIES = 50_000;
const unavailable: LedgerMismatchDecision = {
  observation: 'unavailable',
  hold: true,
  alert: { code: 'ledger_unavailable' },
};

function validLimit(value: number, maximum: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= maximum;
}

function detachEntry(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  return { ...(value as Record<string, unknown>) };
}

async function collectStream(
  reader: LedgerPageReader,
  tenantId: string,
  snapshotId: string,
  maxPages: number,
  maxEntries: number,
): Promise<readonly unknown[] | undefined> {
  const entries: unknown[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
    const page = await reader(cursor);
    if (
      !page ||
      page.tenantId !== tenantId ||
      page.snapshotId !== snapshotId ||
      !Array.isArray(page.entries) ||
      (page.nextCursor !== null && (typeof page.nextCursor !== 'string' || !page.nextCursor.trim()))
    )
      return undefined;
    if (entries.length + page.entries.length > maxEntries) return undefined;
    try {
      for (const entry of page.entries) entries.push(detachEntry(entry));
    } catch {
      return undefined;
    }
    if (page.nextCursor === null) return entries;
    if (seenCursors.has(page.nextCursor)) return undefined;
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  return undefined;
}

/** Collect both complete, identity-bound streams before assessing their detached rows. */
export async function collectLedgerMismatch(
  input: CollectLedgerMismatchInput,
  limits: LedgerSnapshotPageLimits = {},
): Promise<LedgerMismatchDecision> {
  const maxPages = limits.maxPagesPerStream ?? DEFAULT_PAGES;
  const maxEntries = limits.maxEntriesPerStream ?? DEFAULT_ENTRIES;
  if (
    typeof input.tenantId !== 'string' ||
    !input.tenantId.trim() ||
    typeof input.snapshotId !== 'string' ||
    !input.snapshotId.trim() ||
    typeof input.ledgerReader !== 'function' ||
    typeof input.sourceReader !== 'function' ||
    !validLimit(maxPages, MAX_PAGES) ||
    !validLimit(maxEntries, MAX_ENTRIES)
  )
    return { ...unavailable, alert: { code: 'ledger_unavailable' } };
  try {
    const ledger = await collectStream(
      input.ledgerReader,
      input.tenantId,
      input.snapshotId,
      maxPages,
      maxEntries,
    );
    if (!ledger) return { ...unavailable, alert: { code: 'ledger_unavailable' } };
    const source = await collectStream(
      input.sourceReader,
      input.tenantId,
      input.snapshotId,
      maxPages,
      maxEntries,
    );
    if (!source) return { ...unavailable, alert: { code: 'ledger_unavailable' } };
    return assessLedgerMismatch({
      tenantId: input.tenantId,
      previousHold: input.previousHold,
      ledger: { complete: true, entries: ledger },
      source: { complete: true, entries: source },
    });
  } catch {
    return { ...unavailable, alert: { code: 'ledger_unavailable' } };
  }
}
