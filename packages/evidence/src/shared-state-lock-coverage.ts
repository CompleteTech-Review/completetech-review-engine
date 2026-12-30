/** Compares caller-normalized access observations; it does not inspect code or run a race detector. */
export const SHARED_STATE_LOCK_COVERAGE_VERSION = '1.0.0';

const ACCESS_LIMIT = 1000;
const LOCK_LIMIT = 100;
const PAIR_LIMIT = 20000;

export interface SharedStateAccessLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface SharedStateAccessSite {
  /** Stable identity for the same source access in before and after snapshots. */
  readonly siteId: string;
  /** Caller-assigned identity for the shared storage; source variable names are not identities. */
  readonly stateId: string;
  readonly contextId: string;
  /** Contexts explicitly identified by the caller as potentially concurrent with this site. */
  readonly mayRunConcurrentlyWith: readonly string[];
  readonly mode: 'read' | 'write';
  readonly heldLocks: readonly string[];
  readonly lockSetComplete: boolean;
  readonly operation: 'ordinary' | 'unsupported-atomic';
  readonly location: SharedStateAccessLocation;
}

export interface SharedStateAccessSnapshot {
  readonly complete: boolean;
  readonly accesses: readonly SharedStateAccessSite[];
}

export interface SharedStateLockCoverageInput {
  readonly before: SharedStateAccessSnapshot;
  readonly after: SharedStateAccessSnapshot;
}

export interface NewlyUnprotectedSharedStatePair {
  readonly stateId: string;
  readonly siteIds: readonly [string, string];
  readonly locations: readonly [SharedStateAccessLocation, SharedStateAccessLocation];
  readonly evidenceLevel: 'model_inferred';
}

export interface SharedStateLockCoverageReport {
  readonly checkerVersion: typeof SHARED_STATE_LOCK_COVERAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly NewlyUnprotectedSharedStatePair[];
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
  accesses: Map<string, SharedStateAccessSite>;
} {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.accesses) ||
    value.accesses.length > ACCESS_LIMIT
  )
    return invalid();
  const accesses = new Map<string, SharedStateAccessSite>();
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
      !Array.isArray(raw.heldLocks) ||
      raw.heldLocks.length > LOCK_LIMIT
    )
      return invalid();
    if (
      raw.mayRunConcurrentlyWith.some((context) => !isId(context)) ||
      new Set(raw.mayRunConcurrentlyWith).size !== raw.mayRunConcurrentlyWith.length
    )
      return invalid();
    if (
      raw.heldLocks.some((lock) => !isId(lock)) ||
      new Set(raw.heldLocks).size !== raw.heldLocks.length
    )
      return invalid();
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
      heldLocks: [...raw.heldLocks] as string[],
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

function commonLock(a: SharedStateAccessSite, b: SharedStateAccessSite): boolean {
  const locks = new Set(a.heldLocks);
  return b.heldLocks.some((lock) => locks.has(lock));
}

function mayOverlap(a: SharedStateAccessSite, b: SharedStateAccessSite): boolean {
  return (
    a.contextId !== b.contextId &&
    a.mayRunConcurrentlyWith.includes(b.contextId) &&
    b.mayRunConcurrentlyWith.includes(a.contextId)
  );
}

/** Reports only pairs that were protected by a common known lock and lose it in the after snapshot. */
export function compareSharedStateLockCoverage(
  input: SharedStateLockCoverageInput,
): SharedStateLockCoverageReport {
  if (!isRecord(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const findings: NewlyUnprotectedSharedStatePair[] = [];
  const inconclusive: { siteIds?: readonly [string, string]; reason: string }[] = [];
  if (!before.complete || !after.complete) {
    return {
      checkerVersion: SHARED_STATE_LOCK_COVERAGE_VERSION,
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
      if (!commonLock(priorA, priorB) || commonLock(currentA, currentB)) continue;
      findings.push({
        stateId: currentA.stateId,
        siteIds: ids,
        locations: [currentA.location, currentB.location],
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    checkerVersion: SHARED_STATE_LOCK_COVERAGE_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    inconclusive,
  };
}
