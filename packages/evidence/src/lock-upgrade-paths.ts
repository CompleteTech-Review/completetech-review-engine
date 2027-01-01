/** Compares caller-normalized lock event paths; it does not execute programs or observe deadlocks. */
export const LOCK_UPGRADE_PATHS_VERSION = '1.0.0';

const PATH_LIMIT = 1_000;
const EVENT_LIMIT = 10_000;

export interface LockEventLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface LockEvent {
  /** Stable identity for this event site across revisions. */
  readonly siteId: string;
  /** Explicit order within its execution path. */
  readonly order: number;
  /** Caller-assigned lock identity; names alone are not inferred as identities. */
  readonly lockId: string;
  readonly operation: 'acquire-read' | 'release-read' | 'acquire-write' | 'release-write';
  readonly semantics: 'non-upgradable' | 'upgrade-supported' | 'unknown';
  readonly location: LockEventLocation;
}

export interface LockPath {
  /** Stable identity for one mutually exclusive execution path. */
  readonly pathId: string;
  readonly complete: boolean;
  readonly events: readonly LockEvent[];
}

export interface LockUpgradeSnapshot {
  readonly complete: boolean;
  readonly paths: readonly LockPath[];
}

export interface LockUpgradePathsInput {
  readonly before: LockUpgradeSnapshot;
  readonly after: LockUpgradeSnapshot;
}

export interface LockUpgradeFinding {
  readonly lockId: string;
  readonly pathId: string;
  readonly readSiteId: string;
  readonly writeSiteId: string;
  readonly locations: readonly [LockEventLocation, LockEventLocation];
  readonly evidenceLevel: 'model_inferred';
}

export interface LockUpgradePathsReport {
  readonly checkerVersion: typeof LOCK_UPGRADE_PATHS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly LockUpgradeFinding[];
  readonly inconclusive: readonly {
    readonly pathId?: string;
    readonly lockId?: string;
    readonly readSiteId?: string;
    readonly writeSiteId?: string;
    readonly reason: string;
  }[];
}

type Concern = Omit<LockUpgradeFinding, 'evidenceLevel'>;
type PathAnalysis = {
  concerns: Concern[];
  inconclusive: LockUpgradePathsReport['inconclusive'][number][];
};

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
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

function normalizeSnapshot(value: unknown): LockUpgradeSnapshot {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.paths) ||
    value.paths.length > PATH_LIMIT
  )
    return invalid();
  let eventCount = 0;
  const pathIds = new Set<string>();
  const paths = value.paths.map((rawPath): LockPath => {
    if (
      !isRecord(rawPath) ||
      !isId(rawPath.pathId) ||
      pathIds.has(rawPath.pathId) ||
      typeof rawPath.complete !== 'boolean' ||
      !Array.isArray(rawPath.events)
    )
      return invalid();
    pathIds.add(rawPath.pathId);
    eventCount += rawPath.events.length;
    if (eventCount > EVENT_LIMIT) return invalid();
    const orders = new Set<number>();
    const events = rawPath.events.map((raw): LockEvent => {
      if (
        !isRecord(raw) ||
        !isId(raw.siteId) ||
        !Number.isSafeInteger(raw.order) ||
        (raw.order as number) < 0 ||
        orders.has(raw.order as number) ||
        !isId(raw.lockId) ||
        !['acquire-read', 'release-read', 'acquire-write', 'release-write'].includes(
          String(raw.operation),
        ) ||
        !['non-upgradable', 'upgrade-supported', 'unknown'].includes(String(raw.semantics)) ||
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
      orders.add(raw.order as number);
      return {
        siteId: raw.siteId,
        order: raw.order as number,
        lockId: raw.lockId,
        operation: raw.operation as LockEvent['operation'],
        semantics: raw.semantics as LockEvent['semantics'],
        location: {
          file: raw.location.file,
          line: raw.location.line as number,
          column: raw.location.column as number,
        },
      };
    });
    return { pathId: rawPath.pathId, complete: rawPath.complete, events };
  });
  return { complete: value.complete, paths };
}

function analyze(path: LockPath): PathAnalysis {
  const concerns: Concern[] = [];
  const inconclusive: PathAnalysis['inconclusive'] = [];
  const activeReads = new Map<string, LockEvent[]>();
  const events = [...path.events].sort((a, b) => a.order - b.order);
  for (const event of events) {
    if (event.operation === 'acquire-read') {
      const reads = activeReads.get(event.lockId) ?? [];
      reads.push(event);
      activeReads.set(event.lockId, reads);
      continue;
    }
    if (event.operation === 'release-read') {
      const reads = activeReads.get(event.lockId);
      if (!reads?.length) {
        inconclusive.push({
          pathId: path.pathId,
          lockId: event.lockId,
          reason: 'unmatched-read-release',
        });
        continue;
      }
      reads.pop();
      if (reads.length === 0) activeReads.delete(event.lockId);
      continue;
    }
    if (event.operation !== 'acquire-write') continue;
    const reads = activeReads.get(event.lockId) ?? [];
    for (const read of reads) {
      if (
        read.semantics === 'unknown' ||
        event.semantics === 'unknown' ||
        read.semantics !== event.semantics
      ) {
        inconclusive.push({
          pathId: path.pathId,
          lockId: event.lockId,
          readSiteId: read.siteId,
          writeSiteId: event.siteId,
          reason: 'unknown-lock-upgrade-semantics',
        });
      } else if (event.semantics === 'non-upgradable') {
        concerns.push({
          lockId: event.lockId,
          pathId: path.pathId,
          readSiteId: read.siteId,
          writeSiteId: event.siteId,
          locations: [read.location, event.location],
        });
      }
    }
  }
  return { concerns, inconclusive };
}

const concernKey = (item: Concern): string =>
  JSON.stringify([item.pathId, item.lockId, item.readSiteId, item.writeSiteId]);

/** Reports only new, fully-described read-to-write upgrades on a non-upgradable lock. */
export function compareLockUpgradePaths(input: LockUpgradePathsInput): LockUpgradePathsReport {
  if (!isRecord(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive: LockUpgradePathsReport['inconclusive'][number][] = [];
  if (!before.complete || !after.complete) {
    return {
      checkerVersion: LOCK_UPGRADE_PATHS_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [],
      inconclusive: [{ reason: 'incomplete-snapshot' }],
    };
  }
  const beforePaths = new Map(before.paths.map((item) => [item.pathId, item]));
  const baseline = new Set<string>();
  for (const path of before.paths) {
    if (!path.complete) {
      inconclusive.push({ pathId: path.pathId, reason: 'incomplete-before-path' });
      continue;
    }
    for (const item of analyze(path).concerns) baseline.add(concernKey(item));
  }
  const findings: LockUpgradeFinding[] = [];
  for (const path of after.paths) {
    if (!path.complete || beforePaths.get(path.pathId)?.complete === false) {
      inconclusive.push({ pathId: path.pathId, reason: 'incomplete-execution-path' });
      continue;
    }
    const result = analyze(path);
    inconclusive.push(...result.inconclusive);
    for (const item of result.concerns) {
      if (baseline.has(concernKey(item))) continue;
      findings.push({ ...item, evidenceLevel: 'model_inferred' });
    }
  }
  findings.sort((a, b) => {
    const left = concernKey(a);
    const right = concernKey(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return {
    checkerVersion: LOCK_UPGRADE_PATHS_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    inconclusive,
  };
}
