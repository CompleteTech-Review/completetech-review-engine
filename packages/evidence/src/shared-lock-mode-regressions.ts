/** Compares caller-normalized lock acquisitions; it does not inspect source or reproduce races. */
export const SHARED_LOCK_MODE_REGRESSIONS_VERSION = '1.0.0';

const ACCESS_LIMIT = 1000;
const LOCK_LIMIT = 100;
const PAIR_LIMIT = 20000;

export interface SharedLockAccessLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface SharedLockAcquisition {
  /** Caller-assigned identity for this lock instance. */
  readonly lockId: string;
  readonly mode: 'shared' | 'exclusive' | 'unknown';
}

export interface SharedLockAccessSite {
  readonly siteId: string;
  readonly stateId: string;
  readonly contextId: string;
  readonly mayRunConcurrentlyWith: readonly string[];
  readonly mode: 'read' | 'write';
  readonly locks: readonly SharedLockAcquisition[];
  readonly lockSetComplete: boolean;
  readonly operation: 'ordinary' | 'unsupported-atomic';
  readonly location: SharedLockAccessLocation;
}

export interface SharedLockAccessSnapshot {
  readonly complete: boolean;
  readonly accesses: readonly SharedLockAccessSite[];
}

export interface SharedLockModeRegressionInput {
  readonly before: SharedLockAccessSnapshot;
  readonly after: SharedLockAccessSnapshot;
}

export interface SharedLockModeRegression {
  readonly stateId: string;
  readonly siteIds: readonly [string, string];
  readonly locations: readonly [SharedLockAccessLocation, SharedLockAccessLocation];
  readonly evidenceLevel: 'model_inferred';
}

export interface SharedLockModeRegressionReport {
  readonly checkerVersion: typeof SHARED_LOCK_MODE_REGRESSIONS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly SharedLockModeRegression[];
  readonly inconclusive: readonly {
    readonly siteIds?: readonly [string, string];
    readonly reason: string;
  }[];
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

function normalizeSnapshot(value: unknown): {
  complete: boolean;
  accesses: Map<string, SharedLockAccessSite>;
} {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.accesses) ||
    value.accesses.length > ACCESS_LIMIT
  )
    return invalid();
  const accesses = new Map<string, SharedLockAccessSite>();
  for (const raw of value.accesses) {
    if (
      !isRecord(raw) ||
      !isId(raw.siteId) ||
      accesses.has(raw.siteId) ||
      !isId(raw.stateId) ||
      !isId(raw.contextId)
    )
      return invalid();
    if (
      !Array.isArray(raw.mayRunConcurrentlyWith) ||
      raw.mayRunConcurrentlyWith.length > ACCESS_LIMIT ||
      !Array.isArray(raw.locks) ||
      raw.locks.length > LOCK_LIMIT
    )
      return invalid();
    if (
      raw.mayRunConcurrentlyWith.some((context) => !isId(context)) ||
      new Set(raw.mayRunConcurrentlyWith).size !== raw.mayRunConcurrentlyWith.length
    )
      return invalid();
    const lockIds = new Set<string>();
    for (const lock of raw.locks) {
      if (
        !isRecord(lock) ||
        !isId(lock.lockId) ||
        lockIds.has(lock.lockId) ||
        !['shared', 'exclusive', 'unknown'].includes(String(lock.mode))
      )
        return invalid();
      lockIds.add(lock.lockId);
    }
    if (raw.mode !== 'read' && raw.mode !== 'write') return invalid();
    if (typeof raw.lockSetComplete !== 'boolean') return invalid();
    if (raw.operation !== 'ordinary' && raw.operation !== 'unsupported-atomic') return invalid();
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
    accesses.set(raw.siteId, {
      siteId: raw.siteId,
      stateId: raw.stateId,
      contextId: raw.contextId,
      mayRunConcurrentlyWith: [...raw.mayRunConcurrentlyWith] as string[],
      mode: raw.mode,
      locks: raw.locks.map((lock) => ({
        lockId: (lock as Record<string, unknown>).lockId as string,
        mode: (lock as Record<string, unknown>).mode as SharedLockAcquisition['mode'],
      })),
      lockSetComplete: raw.lockSetComplete,
      operation: raw.operation,
      location: {
        file: raw.location.file,
        line: raw.location.line as number,
        column: raw.location.column as number,
      },
    });
  }
  return { complete: value.complete, accesses };
}

function mayOverlap(a: SharedLockAccessSite, b: SharedLockAccessSite): boolean {
  return (
    a.contextId !== b.contextId &&
    a.mayRunConcurrentlyWith.includes(b.contextId) &&
    b.mayRunConcurrentlyWith.includes(a.contextId)
  );
}
function lockMap(site: SharedLockAccessSite): Map<string, SharedLockAcquisition['mode']> {
  return new Map(site.locks.map(({ lockId, mode }) => [lockId, mode]));
}
function hasExclusiveCommonLock(a: SharedLockAccessSite, b: SharedLockAccessSite): boolean {
  const locks = lockMap(a);
  return b.locks.some(
    ({ lockId, mode }) => mode === 'exclusive' && locks.get(lockId) === 'exclusive',
  );
}
function hasUnknownCommonLock(a: SharedLockAccessSite, b: SharedLockAccessSite): boolean {
  const locks = lockMap(a);
  return b.locks.some(({ lockId, mode }) => mode === 'unknown' || locks.get(lockId) === 'unknown');
}

/** Reports when a previously exclusive common lock no longer excludes a write pair. */
export function compareSharedLockModeRegressions(
  input: SharedLockModeRegressionInput,
): SharedLockModeRegressionReport {
  if (!isRecord(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const findings: SharedLockModeRegression[] = [];
  const inconclusive: { siteIds?: readonly [string, string]; reason: string }[] = [];
  if (!before.complete || !after.complete) {
    return {
      checkerVersion: SHARED_LOCK_MODE_REGRESSIONS_VERSION,
      evidenceLevel: 'model_inferred',
      findings,
      inconclusive: [{ reason: 'incomplete-snapshot' }],
    };
  }
  const sites = [...after.accesses.values()].sort((a, b) => compareText(a.siteId, b.siteId));
  let pairs = 0;
  for (let left = 0; left < sites.length; left++) {
    for (let right = left + 1; right < sites.length; right++) {
      const currentA = sites[left]!;
      const currentB = sites[right]!;
      if (currentA.stateId !== currentB.stateId || !mayOverlap(currentA, currentB)) continue;
      if (++pairs > PAIR_LIMIT) return invalid();
      const ids = [currentA.siteId, currentB.siteId] as const;
      const priorA = before.accesses.get(currentA.siteId);
      const priorB = before.accesses.get(currentB.siteId);
      if (
        !priorA ||
        !priorB ||
        priorA.stateId !== currentA.stateId ||
        priorB.stateId !== currentB.stateId ||
        !mayOverlap(priorA, priorB)
      )
        continue;
      if (
        [priorA, priorB, currentA, currentB].some((site) => site.operation === 'unsupported-atomic')
      ) {
        inconclusive.push({ siteIds: ids, reason: 'unsupported-atomic-operation' });
        continue;
      }
      if (currentA.mode === 'read' && currentB.mode === 'read') continue;
      if ([priorA, priorB, currentA, currentB].some((site) => !site.lockSetComplete)) {
        inconclusive.push({ siteIds: ids, reason: 'unknown-lock-coverage' });
        continue;
      }
      if (hasExclusiveCommonLock(currentA, currentB)) continue;
      if (!hasExclusiveCommonLock(priorA, priorB)) {
        if (hasUnknownCommonLock(priorA, priorB)) {
          inconclusive.push({ siteIds: ids, reason: 'unknown-lock-mode' });
        }
        continue;
      }
      if (hasUnknownCommonLock(currentA, currentB)) {
        inconclusive.push({ siteIds: ids, reason: 'unknown-lock-mode' });
        continue;
      }
      findings.push({
        stateId: currentA.stateId,
        siteIds: ids,
        locations: [currentA.location, currentB.location],
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    checkerVersion: SHARED_LOCK_MODE_REGRESSIONS_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    inconclusive,
  };
}
