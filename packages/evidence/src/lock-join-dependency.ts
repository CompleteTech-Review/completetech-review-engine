import { NormalizationError } from './sarif.js';

/** Version of the normalized RaceWatch lock-join dependency check. */
export const LOCK_JOIN_DEPENDENCY_VERSION = '1.0.0';

const MAX_OBSERVATIONS = 2000;
const MAX_LOCKS_PER_OBSERVATION = 100;
const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 1024;

const JOIN_MODES = new Set(['blocking', 'nonblocking_poll']);
const WORKER_STATES = new Set(['active', 'completed', 'cancelled_before_join', 'unknown']);
const LOCK_MODES = new Set(['exclusive', 'shared']);
const ACQUISITION_ORDERS = new Set(['before', 'after', 'unknown']);

export interface LockJoinLocation {
  readonly path: string;
  readonly line: number;
}

export interface HeldLockObservation {
  readonly lockId: string;
  readonly mode: 'exclusive' | 'shared';
  readonly releasedBeforeJoin: boolean;
}

export interface JoinObservation {
  /** Stable normalized path identifier shared with worker acquisition observations. */
  readonly pathId: string;
  readonly feasible: boolean;
  readonly pathComplete: boolean;
  readonly joiningActor: string;
  readonly joinedActor: string;
  readonly joinMode: 'blocking' | 'nonblocking_poll';
  readonly workerState: 'active' | 'completed' | 'cancelled_before_join' | 'unknown';
  /** Caller-normalized lock identities held at the join site. */
  readonly heldLocks: readonly HeldLockObservation[];
  readonly location: LockJoinLocation;
}

export interface WorkerLockAcquisition {
  /** Stable normalized path identifier matching a join observation's pathId. */
  readonly pathId: string;
  readonly feasible: boolean;
  readonly pathComplete: boolean;
  readonly workerActor: string;
  readonly lockId: string;
  readonly required: boolean;
  readonly orderBeforeCompletion: 'before' | 'after' | 'unknown';
  readonly location: LockJoinLocation;
}

export interface LockJoinDependencyInput {
  readonly complete: boolean;
  readonly joins: readonly JoinObservation[];
  readonly acquisitions: readonly WorkerLockAcquisition[];
}

export interface LockJoinDependencyFinding {
  readonly code: 'possible-blocking-join-lock-dependency';
  readonly pathId: string;
  readonly joiningActor: string;
  readonly joinedActor: string;
  readonly matchingLocks: readonly string[];
  readonly joinLocation: LockJoinLocation;
  readonly acquisitionLocations: readonly {
    readonly lockId: string;
    readonly location: LockJoinLocation;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

export interface LockJoinDependencyInconclusive {
  readonly reason:
    | 'incomplete-snapshot'
    | 'incomplete-path'
    | 'unknown-worker-state'
    | 'unknown-acquisition-order';
  readonly pathId?: string;
  readonly joiningActor?: string;
  readonly joinedActor?: string;
  readonly lockId?: string;
}

export interface LockJoinDependencyResult {
  readonly checkerVersion: typeof LOCK_JOIN_DEPENDENCY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly complete: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly LockJoinDependencyFinding[];
  readonly inconclusive: readonly LockJoinDependencyInconclusive[];
  readonly summary: string;
}

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code <= 0x1f || code === 0x7f;
  });
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    !hasControlCharacter(value)
  );
}

function validPath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH_LENGTH ||
    value.startsWith('/') ||
    value.includes('\\') ||
    hasControlCharacter(value)
  ) {
    return false;
  }
  return value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateLocation(value: unknown): LockJoinLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NormalizationError('invalid_input');
  }
  const location = value as Partial<LockJoinLocation>;
  if (!validPath(location.path) || !Number.isSafeInteger(location.line) || location.line! < 1) {
    throw new NormalizationError('invalid_input');
  }
  return { path: location.path, line: location.line! };
}

function normalizeHeldLocks(value: unknown): HeldLockObservation[] {
  if (!Array.isArray(value) || value.length > MAX_LOCKS_PER_OBSERVATION) {
    throw new NormalizationError('invalid_input');
  }
  const unique = new Map<string, HeldLockObservation>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new NormalizationError('invalid_input');
    }
    const lock = raw as Partial<HeldLockObservation>;
    if (
      !validId(lock.lockId) ||
      typeof lock.mode !== 'string' ||
      !LOCK_MODES.has(lock.mode) ||
      typeof lock.releasedBeforeJoin !== 'boolean'
    ) {
      throw new NormalizationError('invalid_input');
    }
    const normalized: HeldLockObservation = {
      lockId: lock.lockId,
      mode: lock.mode as HeldLockObservation['mode'],
      releasedBeforeJoin: lock.releasedBeforeJoin,
    };
    const key = JSON.stringify([normalized.lockId, normalized.mode, normalized.releasedBeforeJoin]);
    unique.set(key, normalized);
  }
  return [...unique.values()].sort(
    (a, b) =>
      compareText(a.lockId, b.lockId) ||
      compareText(a.mode, b.mode) ||
      Number(a.releasedBeforeJoin) - Number(b.releasedBeforeJoin),
  );
}

function normalizeJoin(value: unknown): JoinObservation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NormalizationError('invalid_input');
  }
  const item = value as Partial<JoinObservation>;
  if (
    !validId(item.pathId) ||
    typeof item.feasible !== 'boolean' ||
    typeof item.pathComplete !== 'boolean' ||
    !validId(item.joiningActor) ||
    !validId(item.joinedActor) ||
    item.joiningActor === item.joinedActor ||
    typeof item.joinMode !== 'string' ||
    !JOIN_MODES.has(item.joinMode) ||
    typeof item.workerState !== 'string' ||
    !WORKER_STATES.has(item.workerState)
  ) {
    throw new NormalizationError('invalid_input');
  }
  return {
    pathId: item.pathId,
    feasible: item.feasible,
    pathComplete: item.pathComplete,
    joiningActor: item.joiningActor,
    joinedActor: item.joinedActor,
    joinMode: item.joinMode as JoinObservation['joinMode'],
    workerState: item.workerState as JoinObservation['workerState'],
    heldLocks: normalizeHeldLocks(item.heldLocks),
    location: validateLocation(item.location),
  };
}

function normalizeAcquisition(value: unknown): WorkerLockAcquisition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NormalizationError('invalid_input');
  }
  const item = value as Partial<WorkerLockAcquisition>;
  if (
    !validId(item.pathId) ||
    typeof item.feasible !== 'boolean' ||
    typeof item.pathComplete !== 'boolean' ||
    !validId(item.workerActor) ||
    !validId(item.lockId) ||
    typeof item.required !== 'boolean' ||
    typeof item.orderBeforeCompletion !== 'string' ||
    !ACQUISITION_ORDERS.has(item.orderBeforeCompletion)
  ) {
    throw new NormalizationError('invalid_input');
  }
  return {
    pathId: item.pathId,
    feasible: item.feasible,
    pathComplete: item.pathComplete,
    workerActor: item.workerActor,
    lockId: item.lockId,
    required: item.required,
    orderBeforeCompletion:
      item.orderBeforeCompletion as WorkerLockAcquisition['orderBeforeCompletion'],
    location: validateLocation(item.location),
  };
}

function joinKey(item: JoinObservation): string {
  return JSON.stringify([
    item.pathId,
    item.feasible,
    item.pathComplete,
    item.joiningActor,
    item.joinedActor,
    item.joinMode,
    item.workerState,
    item.heldLocks.map((lock) => [lock.lockId, lock.mode, lock.releasedBeforeJoin]),
    item.location.path,
    item.location.line,
  ]);
}

function acquisitionKey(item: WorkerLockAcquisition): string {
  return JSON.stringify([
    item.pathId,
    item.feasible,
    item.pathComplete,
    item.workerActor,
    item.lockId,
    item.required,
    item.orderBeforeCompletion,
    item.location.path,
    item.location.line,
  ]);
}

function inconclusiveKey(item: LockJoinDependencyInconclusive): string {
  return JSON.stringify([
    item.reason,
    item.pathId ?? '',
    item.joiningActor ?? '',
    item.joinedActor ?? '',
    item.lockId ?? '',
  ]);
}

function compareLocation(a: LockJoinLocation, b: LockJoinLocation): number {
  return compareText(a.path, b.path) || a.line - b.line;
}

/**
 * Compares caller-normalized finite observations of blocking joins and worker
 * lock acquisitions on the same feasible path. It is an advisory Tier 0 check:
 * it does not execute threads, inspect source code, or prove a deadlock.
 */
export function findLockJoinDependencies(input: LockJoinDependencyInput): LockJoinDependencyResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.joins) ||
    !Array.isArray(input.acquisitions) ||
    input.joins.length > MAX_OBSERVATIONS ||
    input.acquisitions.length > MAX_OBSERVATIONS
  ) {
    throw new NormalizationError('invalid_input');
  }

  const joinsByKey = new Map<string, JoinObservation>();
  for (const rawJoin of input.joins) {
    const normalized = normalizeJoin(rawJoin);
    joinsByKey.set(joinKey(normalized), normalized);
  }

  const acquisitionsByKey = new Map<string, WorkerLockAcquisition>();
  for (const rawAcquisition of input.acquisitions) {
    const normalized = normalizeAcquisition(rawAcquisition);
    acquisitionsByKey.set(acquisitionKey(normalized), normalized);
  }

  if (!input.complete) {
    return Object.freeze({
      checkerVersion: LOCK_JOIN_DEPENDENCY_VERSION,
      status: 'inconclusive',
      complete: false,
      evidenceLevel: 'model_inferred',
      findings: Object.freeze([]),
      inconclusive: Object.freeze([Object.freeze({ reason: 'incomplete-snapshot' as const })]),
      summary:
        'Lock-join dependency inventory is incomplete; no conclusion can be drawn from missing observations.',
    });
  }

  const acquisitionsByPathAndWorker = new Map<string, WorkerLockAcquisition[]>();
  for (const acquisition of acquisitionsByKey.values()) {
    if (!acquisition.feasible || !acquisition.required) continue;
    const key = JSON.stringify([acquisition.pathId, acquisition.workerActor]);
    let list = acquisitionsByPathAndWorker.get(key);
    if (!list) {
      list = [];
      acquisitionsByPathAndWorker.set(key, list);
    }
    list.push(acquisition);
  }

  const inconclusiveMap = new Map<string, LockJoinDependencyInconclusive>();
  const findings: LockJoinDependencyFinding[] = [];

  for (const join of joinsByKey.values()) {
    if (
      !join.feasible ||
      join.joinMode !== 'blocking' ||
      join.workerState === 'completed' ||
      join.workerState === 'cancelled_before_join'
    ) {
      continue;
    }

    if (!join.pathComplete) {
      const entry: LockJoinDependencyInconclusive = {
        reason: 'incomplete-path',
        pathId: join.pathId,
        joiningActor: join.joiningActor,
        joinedActor: join.joinedActor,
      };
      inconclusiveMap.set(inconclusiveKey(entry), Object.freeze(entry));
      continue;
    }

    if (join.workerState === 'unknown') {
      const entry: LockJoinDependencyInconclusive = {
        reason: 'unknown-worker-state',
        pathId: join.pathId,
        joiningActor: join.joiningActor,
        joinedActor: join.joinedActor,
      };
      inconclusiveMap.set(inconclusiveKey(entry), Object.freeze(entry));
      continue;
    }

    const activeExclusiveLocks = new Set(
      join.heldLocks
        .filter((lock) => lock.mode === 'exclusive' && !lock.releasedBeforeJoin)
        .map((lock) => lock.lockId),
    );
    if (activeExclusiveLocks.size === 0) continue;

    const candidateAcquisitions =
      acquisitionsByPathAndWorker.get(JSON.stringify([join.pathId, join.joinedActor])) ?? [];

    const matchedLocations: { lockId: string; location: LockJoinLocation }[] = [];
    const matchedLockSet = new Set<string>();

    for (const acquisition of candidateAcquisitions) {
      if (!activeExclusiveLocks.has(acquisition.lockId)) continue;

      if (!acquisition.pathComplete) {
        const entry: LockJoinDependencyInconclusive = {
          reason: 'incomplete-path',
          pathId: join.pathId,
          joiningActor: join.joiningActor,
          joinedActor: join.joinedActor,
          lockId: acquisition.lockId,
        };
        inconclusiveMap.set(inconclusiveKey(entry), Object.freeze(entry));
        continue;
      }

      if (acquisition.orderBeforeCompletion === 'unknown') {
        const entry: LockJoinDependencyInconclusive = {
          reason: 'unknown-acquisition-order',
          pathId: join.pathId,
          joiningActor: join.joiningActor,
          joinedActor: join.joinedActor,
          lockId: acquisition.lockId,
        };
        inconclusiveMap.set(inconclusiveKey(entry), Object.freeze(entry));
        continue;
      }

      if (acquisition.orderBeforeCompletion !== 'before') continue;

      matchedLockSet.add(acquisition.lockId);
      matchedLocations.push({
        lockId: acquisition.lockId,
        location: Object.freeze({ ...acquisition.location }),
      });
    }

    if (matchedLockSet.size === 0) continue;

    matchedLocations.sort(
      (a, b) => compareText(a.lockId, b.lockId) || compareLocation(a.location, b.location),
    );

    findings.push(
      Object.freeze({
        code: 'possible-blocking-join-lock-dependency',
        pathId: join.pathId,
        joiningActor: join.joiningActor,
        joinedActor: join.joinedActor,
        matchingLocks: Object.freeze([...matchedLockSet].sort(compareText)),
        joinLocation: Object.freeze({ ...join.location }),
        acquisitionLocations: Object.freeze(matchedLocations.map((entry) => Object.freeze(entry))),
        evidenceLevel: 'model_inferred',
      }),
    );
  }

  findings.sort(
    (a, b) =>
      compareText(a.pathId, b.pathId) ||
      compareText(a.joiningActor, b.joiningActor) ||
      compareText(a.joinedActor, b.joinedActor) ||
      compareLocation(a.joinLocation, b.joinLocation) ||
      compareText(a.matchingLocks.join('\u0000'), b.matchingLocks.join('\u0000')),
  );

  const inconclusive = [...inconclusiveMap.values()].sort(
    (a, b) =>
      compareText(a.reason, b.reason) ||
      compareText(a.pathId ?? '', b.pathId ?? '') ||
      compareText(a.joiningActor ?? '', b.joiningActor ?? '') ||
      compareText(a.joinedActor ?? '', b.joinedActor ?? '') ||
      compareText(a.lockId ?? '', b.lockId ?? ''),
  );

  const status = inconclusive.length > 0 ? 'inconclusive' : 'complete';

  const summary =
    status === 'inconclusive'
      ? `Lock-join dependency inventory is inconclusive (${inconclusive.length} inconclusive item${inconclusive.length === 1 ? '' : 's'}, ${findings.length} possible blocking join dependenc${findings.length === 1 ? 'y' : 'ies'}).`
      : findings.length === 0
        ? 'Complete lock-join dependency inventory contains no observed blocking join holding a lock required by the joined worker.'
        : `Observed ${findings.length} possible blocking join${findings.length === 1 ? '' : 's'} while holding a lock required by the joined worker.`;

  return Object.freeze({
    checkerVersion: LOCK_JOIN_DEPENDENCY_VERSION,
    status,
    complete: input.complete,
    evidenceLevel: 'model_inferred',
    findings: Object.freeze(findings),
    inconclusive: Object.freeze(inconclusive),
    summary,
  });
}
