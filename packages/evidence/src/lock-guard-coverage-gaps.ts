/** Compares caller-normalized access sites; it does not inspect code or establish a race. */
export const LOCK_GUARD_COVERAGE_GAPS_VERSION = '1.0.0';

const ACCESS_LIMIT = 1000;
const LOCK_LIMIT = 100;

export interface LockGuardAccessLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface LockGuardAccessSite {
  /** Stable identity for a source access across snapshots; new accesses may have new identities. */
  readonly siteId: string;
  /** Caller-assigned stable identities; names and source positions are not identities. */
  readonly operationId: string;
  readonly stateId: string;
  /** The lock the caller says this access must hold to protect this state operation. */
  readonly requiredLockId: string;
  readonly heldLocks: readonly string[];
  readonly lockSetComplete: boolean;
  readonly location: LockGuardAccessLocation;
}

export interface LockGuardAccessSnapshot {
  readonly complete: boolean;
  readonly accesses: readonly LockGuardAccessSite[];
}

export interface LockGuardCoverageGapsInput {
  readonly before: LockGuardAccessSnapshot;
  readonly after: LockGuardAccessSnapshot;
}

export interface LockGuardCoverageGap {
  readonly operationId: string;
  readonly stateId: string;
  readonly requiredLockId: string;
  readonly protectedWitness: {
    readonly siteId: string;
    readonly location: LockGuardAccessLocation;
  };
  readonly unprotectedSites: readonly {
    readonly siteId: string;
    readonly location: LockGuardAccessLocation;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

export interface LockGuardCoverageGapsReport {
  readonly checkerVersion: typeof LOCK_GUARD_COVERAGE_GAPS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly LockGuardCoverageGap[];
  readonly inconclusive: readonly {
    readonly operationId?: string;
    readonly stateId?: string;
    readonly requiredLockId?: string;
    readonly reason: 'incomplete-snapshot' | 'unknown-lock-coverage';
  }[];
}

type Group = {
  operationId: string;
  stateId: string;
  requiredLockId: string;
  sites: LockGuardAccessSite[];
};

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

function normalizeSnapshot(value: unknown): { complete: boolean; accesses: LockGuardAccessSite[] } {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.accesses) ||
    value.accesses.length > ACCESS_LIMIT
  )
    return invalid();

  const ids = new Set<string>();
  const accesses: LockGuardAccessSite[] = [];
  for (const raw of value.accesses) {
    if (
      !isRecord(raw) ||
      !isId(raw.siteId) ||
      ids.has(raw.siteId) ||
      !isId(raw.operationId) ||
      !isId(raw.stateId) ||
      !isId(raw.requiredLockId) ||
      !Array.isArray(raw.heldLocks) ||
      raw.heldLocks.length > LOCK_LIMIT ||
      raw.heldLocks.some((lock) => !isId(lock)) ||
      new Set(raw.heldLocks).size !== raw.heldLocks.length ||
      typeof raw.lockSetComplete !== 'boolean' ||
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
    ids.add(raw.siteId);
    accesses.push({
      siteId: raw.siteId,
      operationId: raw.operationId,
      stateId: raw.stateId,
      requiredLockId: raw.requiredLockId,
      heldLocks: [...raw.heldLocks] as string[],
      lockSetComplete: raw.lockSetComplete,
      location: {
        file: raw.location.file,
        line: raw.location.line as number,
        column: raw.location.column as number,
      },
    });
  }
  return { complete: value.complete, accesses };
}

function group(accesses: readonly LockGuardAccessSite[]): Map<string, Group> {
  const groups = new Map<string, Group>();
  for (const site of accesses) {
    const key = JSON.stringify([site.operationId, site.stateId, site.requiredLockId]);
    let current = groups.get(key);
    if (!current) {
      current = {
        operationId: site.operationId,
        stateId: site.stateId,
        requiredLockId: site.requiredLockId,
        sites: [],
      };
      groups.set(key, current);
    }
    current.sites.push(site);
  }
  return groups;
}

/** Reports only transitions from complete required-lock coverage to partial coverage. */
export function compareLockGuardCoverageGaps(
  input: LockGuardCoverageGapsInput,
): LockGuardCoverageGapsReport {
  if (!isRecord(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const findings: LockGuardCoverageGap[] = [];
  const inconclusive: LockGuardCoverageGapsReport['inconclusive'][number][] = [];
  if (!before.complete || !after.complete) {
    return {
      checkerVersion: LOCK_GUARD_COVERAGE_GAPS_VERSION,
      evidenceLevel: 'model_inferred',
      findings,
      inconclusive: [{ reason: 'incomplete-snapshot' }],
    };
  }

  const beforeGroups = group(before.accesses);
  const afterGroups = group(after.accesses);
  const ordered = [...afterGroups.entries()].sort(([a], [b]) => compareText(a, b));
  for (const [key, current] of ordered) {
    const prior = beforeGroups.get(key);
    if (!prior || prior.sites.length === 0) continue;
    if ([...prior.sites, ...current.sites].some((site) => !site.lockSetComplete)) {
      inconclusive.push({
        operationId: current.operationId,
        stateId: current.stateId,
        requiredLockId: current.requiredLockId,
        reason: 'unknown-lock-coverage',
      });
      continue;
    }
    if (!prior.sites.every((site) => site.heldLocks.includes(current.requiredLockId))) continue;
    const protectedSites = current.sites.filter((site) =>
      site.heldLocks.includes(current.requiredLockId),
    );
    const unprotectedSites = current.sites.filter(
      (site) => !site.heldLocks.includes(current.requiredLockId),
    );
    if (protectedSites.length === 0 || unprotectedSites.length === 0) continue;
    protectedSites.sort((a, b) => compareText(a.siteId, b.siteId));
    unprotectedSites.sort((a, b) => compareText(a.siteId, b.siteId));
    const witness = protectedSites[0]!;
    findings.push({
      operationId: current.operationId,
      stateId: current.stateId,
      requiredLockId: current.requiredLockId,
      protectedWitness: { siteId: witness.siteId, location: witness.location },
      unprotectedSites: unprotectedSites.map(({ siteId, location }) => ({ siteId, location })),
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    checkerVersion: LOCK_GUARD_COVERAGE_GAPS_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    inconclusive,
  };
}
