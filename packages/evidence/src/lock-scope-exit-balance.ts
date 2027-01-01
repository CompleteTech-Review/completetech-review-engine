/** Checks caller-normalized finite lock paths; it does not inspect source or execute code. */
export const LOCK_SCOPE_EXIT_BALANCE_VERSION = '1.0.0';

const PATH_LIMIT = 1000;
const EVENT_LIMIT = 1000;
const ID_LIMIT = 256;
const FILE_LIMIT = 512;

export interface LockScopeLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export type LockScopeEvent =
  | {
      readonly kind: 'acquire';
      readonly lockId: string;
      readonly scopeId: string;
      /** Declared recursive ownership depth, starting at one. */
      readonly depth: number;
      readonly success: 'acquired' | 'failed';
      readonly location: LockScopeLocation;
    }
  | {
      readonly kind: 'release';
      readonly lockId: string;
      readonly scopeId: string;
      /** Declared recursive ownership depth being released, starting at one. */
      readonly depth: number;
      readonly location: LockScopeLocation;
    };

export interface LockScopePath {
  readonly pathId: string;
  readonly complete: boolean;
  /** `unknown` means ownership entering the modeled region was not enumerated. */
  readonly entryOwnership: 'known' | 'unknown';
  readonly events: readonly LockScopeEvent[];
}

export interface LockScopeExitBalanceInput {
  readonly paths: readonly LockScopePath[];
}

export interface UnsupportedLockRelease {
  readonly pathId: string;
  readonly lockId: string;
  readonly scopeId: string;
  readonly depth: number;
  readonly reason: 'never-acquired' | 'already-balanced' | 'depth-mismatch';
  readonly releaseLocation: LockScopeLocation;
  readonly acquisitionLocation?: LockScopeLocation;
  readonly evidenceLevel: 'model_inferred';
}

export interface LockScopeExitBalanceReport {
  readonly checkerVersion: typeof LOCK_SCOPE_EXIT_BALANCE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly UnsupportedLockRelease[];
  readonly inconclusive: readonly {
    readonly pathId: string;
    readonly reason: 'incomplete-path' | 'unknown-entry-ownership';
    readonly location?: LockScopeLocation;
  }[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function isId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > ID_LIMIT) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

function normalizeLocation(value: unknown): LockScopeLocation {
  if (
    !isRecord(value) ||
    typeof value.file !== 'string' ||
    value.file.length === 0 ||
    value.file.length > FILE_LIMIT ||
    !Number.isSafeInteger(value.line) ||
    (value.line as number) < 1 ||
    !Number.isSafeInteger(value.column) ||
    (value.column as number) < 1
  )
    return invalid();
  return { file: value.file, line: value.line as number, column: value.column as number };
}

function normalizePath(value: unknown): LockScopePath {
  if (
    !isRecord(value) ||
    !isId(value.pathId) ||
    typeof value.complete !== 'boolean' ||
    (value.entryOwnership !== 'known' && value.entryOwnership !== 'unknown') ||
    !Array.isArray(value.events) ||
    value.events.length > EVENT_LIMIT
  )
    return invalid();
  const events: LockScopeEvent[] = [];
  for (const event of value.events) {
    if (
      !isRecord(event) ||
      (event.kind !== 'acquire' && event.kind !== 'release') ||
      !isId(event.lockId) ||
      !isId(event.scopeId) ||
      !Number.isSafeInteger(event.depth) ||
      (event.depth as number) < 1 ||
      (event.kind === 'acquire' && event.success !== 'acquired' && event.success !== 'failed')
    )
      return invalid();
    events.push({
      kind: event.kind,
      lockId: event.lockId,
      scopeId: event.scopeId,
      depth: event.depth as number,
      ...(event.kind === 'acquire' ? { success: event.success as 'acquired' | 'failed' } : {}),
      location: normalizeLocation(event.location),
    } as LockScopeEvent);
  }
  return {
    pathId: value.pathId,
    complete: value.complete,
    entryOwnership: value.entryOwnership,
    events,
  };
}

/** Reports the first unsupported release on each complete explicit path. */
export function analyzeLockScopeExitBalance(
  input: LockScopeExitBalanceInput,
): LockScopeExitBalanceReport {
  if (!isRecord(input) || !Array.isArray(input.paths) || input.paths.length > PATH_LIMIT)
    return invalid();
  const paths = input.paths.map(normalizePath);
  if (new Set(paths.map((path) => path.pathId)).size !== paths.length) return invalid();

  const findings: UnsupportedLockRelease[] = [];
  const inconclusive: LockScopeExitBalanceReport['inconclusive'][number][] = [];
  for (const path of [...paths].sort((a, b) => compareText(a.pathId, b.pathId))) {
    if (!path.complete) {
      inconclusive.push({ pathId: path.pathId, reason: 'incomplete-path' });
      continue;
    }
    const ownership = new Map<
      string,
      { depths: number[]; acquired: boolean; lastAcquire?: LockScopeLocation }
    >();
    for (const event of path.events) {
      const key = `${event.scopeId.length}:${event.scopeId}${event.lockId}`;
      const state = ownership.get(key) ?? { depths: [], acquired: false };
      if (event.kind === 'acquire') {
        if (event.success === 'acquired') {
          state.depths.push(event.depth);
          state.acquired = true;
          state.lastAcquire = event.location;
        }
        ownership.set(key, state);
        continue;
      }

      if (state.depths.at(-1) === event.depth && event.depth === state.depths.length) {
        state.depths.pop();
        ownership.set(key, state);
        continue;
      }
      if (path.entryOwnership === 'unknown') {
        inconclusive.push({
          pathId: path.pathId,
          reason: 'unknown-entry-ownership',
          location: event.location,
        });
        break;
      }
      findings.push({
        pathId: path.pathId,
        lockId: event.lockId,
        scopeId: event.scopeId,
        depth: event.depth,
        reason:
          state.depths.length > 0
            ? 'depth-mismatch'
            : state.acquired
              ? 'already-balanced'
              : 'never-acquired',
        releaseLocation: event.location,
        ...(state.lastAcquire ? { acquisitionLocation: state.lastAcquire } : {}),
        evidenceLevel: 'model_inferred',
      });
      break;
    }
  }
  return {
    checkerVersion: LOCK_SCOPE_EXIT_BALANCE_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    inconclusive,
  };
}
