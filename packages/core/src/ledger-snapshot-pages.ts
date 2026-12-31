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
    if (!page) return undefined;
    const pageTenantId = page.tenantId;
    const pageSnapshotId = page.snapshotId;
    const pageEntries = page.entries;
    const nextCursor = page.nextCursor;
    if (
      pageTenantId !== tenantId ||
      pageSnapshotId !== snapshotId ||
      !Array.isArray(pageEntries) ||
      (nextCursor !== null && (typeof nextCursor !== 'string' || !nextCursor.trim()))
    )
      return undefined;
    const pageLength = pageEntries.length;
    if (pageLength > maxEntries - entries.length) return undefined;
    try {
      for (let index = 0; index < pageLength; index += 1) {
        if (!Object.hasOwn(pageEntries, index)) return undefined;
        entries.push(detachEntry(pageEntries[index]));
      }
    } catch {
      return undefined;
    }
    if (nextCursor === null) return entries;
    if (seenCursors.has(nextCursor)) return undefined;
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
  return undefined;
}

/** Collect both complete, identity-bound streams before assessing their detached rows. */
export async function collectLedgerMismatch(
  input: CollectLedgerMismatchInput,
  limits: LedgerSnapshotPageLimits = {},
): Promise<LedgerMismatchDecision> {
  try {
    const { tenantId, snapshotId, ledgerReader, sourceReader, previousHold } = input;
    const maxPages = limits.maxPagesPerStream ?? DEFAULT_PAGES;
    const maxEntries = limits.maxEntriesPerStream ?? DEFAULT_ENTRIES;
    if (
      typeof tenantId !== 'string' ||
      !tenantId.trim() ||
      typeof snapshotId !== 'string' ||
      !snapshotId.trim() ||
      typeof ledgerReader !== 'function' ||
      typeof sourceReader !== 'function' ||
      !validLimit(maxPages, MAX_PAGES) ||
      !validLimit(maxEntries, MAX_ENTRIES)
    )
      return { ...unavailable, alert: { code: 'ledger_unavailable' } };
    const ledger = await collectStream(ledgerReader, tenantId, snapshotId, maxPages, maxEntries);
    if (!ledger) return { ...unavailable, alert: { code: 'ledger_unavailable' } };
    const source = await collectStream(sourceReader, tenantId, snapshotId, maxPages, maxEntries);
    if (!source) return { ...unavailable, alert: { code: 'ledger_unavailable' } };
    return assessLedgerMismatch({
      tenantId,
      previousHold,
      ledger: { complete: true, entries: ledger },
      source: { complete: true, entries: source },
    });
  } catch {
    return { ...unavailable, alert: { code: 'ledger_unavailable' } };
  }
}
