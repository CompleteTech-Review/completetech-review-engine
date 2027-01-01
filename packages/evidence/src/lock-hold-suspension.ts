/** Compares caller-normalized suspension observations; it does not parse code, execute concurrent paths, or assert deadlocks. */
export const LOCK_HOLD_SUSPENSION_VERSION = '1.0.0';

const SUSPENSION_LIMIT = 1000;
const LOCK_DESCRIPTOR_LIMIT = 1000;
const HELD_LOCK_LIMIT = 100;
const PAIR_LIMIT = 20000;

export interface LockHoldSuspensionLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export type LockSemantics = 'blocking' | 'async-aware' | 'unknown';

export interface LockDescriptor {
  /** Stable identity for the lock across before and after snapshots. */
  readonly lockId: string;
  /** Whether the caller identified this lock as shared across concurrent contexts. */
  readonly shared: boolean;
  /** Caller-confirmed lock semantics; only 'blocking' may produce a finding. */
  readonly semantics: LockSemantics;
}

export interface LockHoldSuspensionSite {
  /** Stable identity for the enclosing critical section across before and after snapshots. */
  readonly criticalSectionId: string;
  /** Stable identity for the suspension site across before and after snapshots. */
  readonly siteId: string;
  /** Explicit held-lock identities at this suspension point. */
  readonly heldLocks: readonly string[];
  /** Whether the caller confirmed the held-lock set at this site is complete. */
  readonly lockSetComplete: boolean;
  readonly location: LockHoldSuspensionLocation;
}

export interface LockHoldSuspensionSnapshot {
  readonly complete: boolean;
  readonly locks: readonly LockDescriptor[];
  readonly suspensions: readonly LockHoldSuspensionSite[];
}

export interface LockHoldSuspensionInput {
  readonly before: LockHoldSuspensionSnapshot;
  readonly after: LockHoldSuspensionSnapshot;
}

export interface NewlyHeldLockSuspension {
  readonly criticalSectionId: string;
  readonly siteId: string;
  readonly lockId: string;
  readonly location: LockHoldSuspensionLocation;
  readonly evidenceLevel: 'model_inferred';
}

export type LockHoldSuspensionInconclusiveReason =
  | 'incomplete-snapshot'
  | 'unknown-lock-coverage'
  | 'unknown-lock-semantics'
  | 'missing-lock-descriptor'
  | 'changed-lock-semantics';

export interface LockHoldSuspensionInconclusive {
  readonly criticalSectionId?: string;
  readonly siteId?: string;
  readonly lockId?: string;
  readonly reason: LockHoldSuspensionInconclusiveReason;
}

export interface LockHoldSuspensionReport {
  readonly checkerVersion: typeof LOCK_HOLD_SUSPENSION_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly NewlyHeldLockSuspension[];
  readonly inconclusive: readonly LockHoldSuspensionInconclusive[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function isId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

function isLockSemantics(value: unknown): value is LockSemantics {
  return value === 'blocking' || value === 'async-aware' || value === 'unknown';
}

interface NormalizedSnapshot {
  complete: boolean;
  locks: Map<string, LockDescriptor>;
  suspensionsBySection: Map<string, Map<string, LockHoldSuspensionSite>>;
  suspensions: LockHoldSuspensionSite[];
}

function normalizeSnapshot(value: unknown): NormalizedSnapshot {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.locks) ||
    value.locks.length > LOCK_DESCRIPTOR_LIMIT ||
    !Array.isArray(value.suspensions) ||
    value.suspensions.length > SUSPENSION_LIMIT
  )
    return invalid();

  const locks = new Map<string, LockDescriptor>();
  for (const raw of value.locks) {
    if (
      !isRecord(raw) ||
      !isId(raw.lockId) ||
      locks.has(raw.lockId) ||
      typeof raw.shared !== 'boolean' ||
      !isLockSemantics(raw.semantics)
    )
      return invalid();
    locks.set(raw.lockId, {
      lockId: raw.lockId,
      shared: raw.shared,
      semantics: raw.semantics,
    });
  }

  const suspensionsBySection = new Map<string, Map<string, LockHoldSuspensionSite>>();
  const suspensions: LockHoldSuspensionSite[] = [];
  for (const raw of value.suspensions) {
    if (
      !isRecord(raw) ||
      !isId(raw.criticalSectionId) ||
      !isId(raw.siteId) ||
      !Array.isArray(raw.heldLocks) ||
      raw.heldLocks.length > HELD_LOCK_LIMIT ||
      typeof raw.lockSetComplete !== 'boolean'
    )
      return invalid();
    if (
      raw.heldLocks.some((lock) => !isId(lock)) ||
      new Set(raw.heldLocks).size !== raw.heldLocks.length
    )
      return invalid();
    if (
      !isRecord(raw.location) ||
      typeof raw.location.file !== 'string' ||
      raw.location.file.length === 0 ||
      raw.location.file.length > 512 ||
      !Number.isSafeInteger(raw.location.line) ||
      (raw.location.line as number) < 1 ||
      !Number.isSafeInteger(raw.location.column) ||
      (raw.location.column as number) < 1
    )
      return invalid();

    let bySite = suspensionsBySection.get(raw.criticalSectionId);
    if (!bySite) {
      bySite = new Map<string, LockHoldSuspensionSite>();
      suspensionsBySection.set(raw.criticalSectionId, bySite);
    }
    if (bySite.has(raw.siteId)) return invalid();

    const normalized: LockHoldSuspensionSite = {
      criticalSectionId: raw.criticalSectionId,
      siteId: raw.siteId,
      heldLocks: [...(raw.heldLocks as string[])].sort(compareText),
      lockSetComplete: raw.lockSetComplete,
      location: {
        file: raw.location.file,
        line: raw.location.line as number,
        column: raw.location.column as number,
      },
    };
    bySite.set(normalized.siteId, normalized);
    suspensions.push(normalized);
  }

  suspensions.sort(
    (a, b) =>
      compareText(a.criticalSectionId, b.criticalSectionId) || compareText(a.siteId, b.siteId),
  );
  return { complete: value.complete, locks, suspensionsBySection, suspensions };
}

/**
 * Reports newly introduced held-lock and suspension combinations when both
 * inventories are complete and lock semantics are caller-confirmed blocking.
 * Does not claim that a deadlock occurred.
 */
export function compareLockHoldSuspensions(
  input: LockHoldSuspensionInput,
): LockHoldSuspensionReport {
  if (!isRecord(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const findings: NewlyHeldLockSuspension[] = [];
  const inconclusive: LockHoldSuspensionInconclusive[] = [];

  if (!before.complete || !after.complete) {
    return {
      checkerVersion: LOCK_HOLD_SUSPENSION_VERSION,
      evidenceLevel: 'model_inferred',
      findings,
      inconclusive: [{ reason: 'incomplete-snapshot' }],
    };
  }

  let pairs = 0;
  for (const current of after.suspensions) {
    const prior = before.suspensionsBySection.get(current.criticalSectionId)?.get(current.siteId);
    if (!current.lockSetComplete || (prior && !prior.lockSetComplete)) {
      inconclusive.push({
        criticalSectionId: current.criticalSectionId,
        siteId: current.siteId,
        reason: 'unknown-lock-coverage',
      });
      continue;
    }

    const priorLocks = prior ? new Set(prior.heldLocks) : undefined;
    for (const lockId of current.heldLocks) {
      if (++pairs > PAIR_LIMIT) return invalid();
      const afterLock = after.locks.get(lockId);
      if (!afterLock) {
        inconclusive.push({
          criticalSectionId: current.criticalSectionId,
          siteId: current.siteId,
          lockId,
          reason: 'missing-lock-descriptor',
        });
        continue;
      }
      if (!afterLock.shared) continue;
      if (afterLock.semantics === 'unknown') {
        inconclusive.push({
          criticalSectionId: current.criticalSectionId,
          siteId: current.siteId,
          lockId,
          reason: 'unknown-lock-semantics',
        });
        continue;
      }
      if (afterLock.semantics !== 'blocking') continue;

      if (priorLocks?.has(lockId)) {
        const beforeLock = before.locks.get(lockId);
        if (!beforeLock) {
          inconclusive.push({
            criticalSectionId: current.criticalSectionId,
            siteId: current.siteId,
            lockId,
            reason: 'missing-lock-descriptor',
          });
          continue;
        }
        if (beforeLock.semantics === 'unknown') {
          inconclusive.push({
            criticalSectionId: current.criticalSectionId,
            siteId: current.siteId,
            lockId,
            reason: 'unknown-lock-semantics',
          });
          continue;
        }
        if (!beforeLock.shared || beforeLock.semantics !== 'blocking') {
          inconclusive.push({
            criticalSectionId: current.criticalSectionId,
            siteId: current.siteId,
            lockId,
            reason: 'changed-lock-semantics',
          });
        }
        continue;
      }

      findings.push({
        criticalSectionId: current.criticalSectionId,
        siteId: current.siteId,
        lockId,
        location: current.location,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  return {
    checkerVersion: LOCK_HOLD_SUSPENSION_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    inconclusive,
  };
}
