/** A snapshot supplied by a future inventory, not evidence that inventory is complete. */
export interface HistoryRetentionRow {
  readonly id: string;
  readonly tier: 'operational' | 'other' | 'unknown';
  readonly state: 'terminal' | 'active' | 'unknown';
  /** Terminal completion, revocation, expiry, or supersession in epoch milliseconds. */
  readonly terminalAt: number | null;
  /** Clear means all legal, regulatory, and billing holds are known to be absent. */
  readonly tenantHold: 'clear' | 'held' | 'unknown';
  /** The same complete hold check at record scope. */
  readonly recordHold: 'clear' | 'held' | 'unknown';
  /** A verified longer applicable floor, or an explicit finding that none applies. */
  readonly additionalRetentionUntil: number | 'none' | 'unknown';
  /** All directly referencing rows across every tier, if dependenciesComplete is true. */
  readonly referencingIds: readonly string[];
  readonly dependenciesComplete: boolean;
}

export interface HistoryRetentionSnapshot {
  readonly rows: readonly HistoryRetentionRow[];
  readonly rootId: string;
  readonly at: number;
}

const OPERATIONAL_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * ADR-0013 stage-one calculation for the ordinary operational window only.
 * Every reachable row must have clear holds, a verified complete referencing
 * inventory, and satisfy the operational floor. Other tiers remain ineligible.
 * An affirmative result depends on the caller's snapshot being accurate and
 * complete; it is neither an authorization nor a guarantee that a row may be
 * archived or purged. No data is loaded or mutated here.
 */
export function isOperationalArchiveCandidate(snapshot: HistoryRetentionSnapshot): boolean {
  if (!Number.isSafeInteger(snapshot.at) || !snapshot.rootId) return false;
  const rows = new Map<string, HistoryRetentionRow>();
  for (const row of snapshot.rows) {
    if (!row.id || rows.has(row.id)) return false;
    rows.set(row.id, row);
  }
  const pending = [snapshot.rootId];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const row = rows.get(id);
    if (
      !row ||
      row.tier !== 'operational' ||
      row.state !== 'terminal' ||
      row.tenantHold !== 'clear' ||
      row.recordHold !== 'clear' ||
      row.dependenciesComplete !== true ||
      !Number.isSafeInteger(row.terminalAt) ||
      typeof row.terminalAt !== 'number' ||
      snapshot.at - row.terminalAt < OPERATIONAL_WINDOW_MS ||
      (row.additionalRetentionUntil !== 'none' &&
        (typeof row.additionalRetentionUntil !== 'number' ||
          !Number.isSafeInteger(row.additionalRetentionUntil) ||
          snapshot.at < row.additionalRetentionUntil)) ||
      !Array.isArray(row.referencingIds)
    )
      return false;
    for (const child of row.referencingIds) {
      if (typeof child !== 'string' || !child) return false;
      pending.push(child);
    }
  }
  return true;
}
