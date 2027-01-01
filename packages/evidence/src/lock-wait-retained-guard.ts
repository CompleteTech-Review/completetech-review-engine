import { NormalizationError } from './sarif.js';

const MAX_OBSERVATIONS = 2000;
const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 1024;

export interface LockWaitLocation {
  readonly path: string;
  readonly line: number;
}

export interface LockWaitObservation {
  readonly actor: string;
  readonly condition: string;
  readonly associatedMutex: string;
  /** The caller reports whether wait releases this mutex before blocking. */
  readonly associatedMutexReleasedBeforeWait: boolean;
  /** Omit both retained fields when lock ownership is unknown. */
  readonly retainedLock?: string;
  readonly retainedAcquisition?: LockWaitLocation;
  readonly retainedAcquisitionOrder?: number;
  readonly waitOrder: number;
  readonly location: LockWaitLocation;
}

export interface LockNotifierObservation {
  readonly actor: string;
  readonly condition: string;
  /** Stable caller supplied identity for one alternative notifying path. */
  readonly pathId: string;
  readonly acquiredLock?: string;
  readonly acquisition?: LockWaitLocation;
  readonly acquisitionOrder?: number;
  readonly signalOrder: number;
  readonly signal: LockWaitLocation;
}

export interface LockWaitRetainedGuardFinding {
  readonly actor: string;
  readonly condition: string;
  readonly associatedMutex: string;
  readonly retainedLock: string;
  readonly wait: LockWaitLocation;
  readonly retainedAcquisition: LockWaitLocation;
  readonly notifier: {
    readonly actor: string;
    readonly pathId: string;
    readonly acquisition: LockWaitLocation;
    readonly signal: LockWaitLocation;
  };
  readonly evidenceLevel: 'model_inferred';
}

export interface LockWaitRetainedGuardResult {
  readonly complete: boolean;
  readonly notifierCoverageComplete: boolean;
  readonly inconclusive: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly LockWaitRetainedGuardFinding[];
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
  )
    return false;
  return value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}

function validateLocation(value: unknown): asserts value is LockWaitLocation {
  if (
    !value ||
    typeof value !== 'object' ||
    !validPath((value as LockWaitLocation).path) ||
    !Number.isSafeInteger((value as LockWaitLocation).line) ||
    (value as LockWaitLocation).line < 1
  )
    throw new NormalizationError('invalid_input');
}

function validateWait(value: unknown): asserts value is LockWaitObservation {
  if (!value || typeof value !== 'object') throw new NormalizationError('invalid_input');
  const item = value as Partial<LockWaitObservation>;
  if (
    !validId(item.actor) ||
    !validId(item.condition) ||
    !validId(item.associatedMutex) ||
    typeof item.associatedMutexReleasedBeforeWait !== 'boolean' ||
    !Number.isSafeInteger(item.waitOrder) ||
    item.waitOrder! < 0
  )
    throw new NormalizationError('invalid_input');
  validateLocation(item.location);
  if (
    (item.retainedLock === undefined) !== (item.retainedAcquisition === undefined) ||
    (item.retainedLock === undefined) !== (item.retainedAcquisitionOrder === undefined)
  ) {
    throw new NormalizationError('invalid_input');
  }
  if (item.retainedLock !== undefined) {
    if (!validId(item.retainedLock) || item.retainedLock === item.associatedMutex) {
      throw new NormalizationError('invalid_input');
    }
    if (!Number.isSafeInteger(item.retainedAcquisitionOrder)) {
      throw new NormalizationError('invalid_input');
    }
    validateLocation(item.retainedAcquisition);
  }
}

function validateNotifier(value: unknown): asserts value is LockNotifierObservation {
  if (!value || typeof value !== 'object') throw new NormalizationError('invalid_input');
  const item = value as Partial<LockNotifierObservation>;
  if (
    !validId(item.actor) ||
    !validId(item.condition) ||
    !validId(item.pathId) ||
    !Number.isSafeInteger(item.signalOrder) ||
    item.signalOrder! < 0
  ) {
    throw new NormalizationError('invalid_input');
  }
  validateLocation(item.signal);
  if (
    (item.acquiredLock === undefined) !== (item.acquisition === undefined) ||
    (item.acquiredLock === undefined) !== (item.acquisitionOrder === undefined)
  ) {
    throw new NormalizationError('invalid_input');
  }
  if (item.acquiredLock !== undefined) {
    if (!validId(item.acquiredLock)) throw new NormalizationError('invalid_input');
    if (!Number.isSafeInteger(item.acquisitionOrder)) {
      throw new NormalizationError('invalid_input');
    }
    validateLocation(item.acquisition);
  }
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compares caller-normalized lock identities and explicit wait/notifier observations.
 * This bounded advisory analysis does not inspect or execute repository code.
 */
export function findLockWaitRetainedGuards(snapshot: {
  readonly complete: boolean;
  readonly notifierCoverageComplete: boolean;
  readonly waits: readonly LockWaitObservation[];
  readonly notifiers: readonly LockNotifierObservation[];
}): LockWaitRetainedGuardResult {
  if (
    !snapshot ||
    typeof snapshot.complete !== 'boolean' ||
    typeof snapshot.notifierCoverageComplete !== 'boolean' ||
    !Array.isArray(snapshot.waits) ||
    !Array.isArray(snapshot.notifiers) ||
    snapshot.waits.length + snapshot.notifiers.length > MAX_OBSERVATIONS
  )
    throw new NormalizationError('invalid_input');

  for (const wait of snapshot.waits) validateWait(wait);
  for (const notifier of snapshot.notifiers) validateNotifier(notifier);

  const findings: LockWaitRetainedGuardFinding[] = [];
  const unknownOwnership = snapshot.waits.some(
    (wait) => wait.associatedMutexReleasedBeforeWait && wait.retainedLock === undefined,
  );
  if (snapshot.complete && snapshot.notifierCoverageComplete) {
    const notifiers = [...snapshot.notifiers].sort(
      (a, b) =>
        compareText(a.condition, b.condition) ||
        compareText(a.pathId, b.pathId) ||
        a.signalOrder - b.signalOrder,
    );
    const uniqueWaits = new Map<string, LockWaitObservation>();
    for (const wait of snapshot.waits) {
      uniqueWaits.set(
        JSON.stringify([
          wait.actor,
          wait.condition,
          wait.associatedMutex,
          wait.associatedMutexReleasedBeforeWait,
          wait.retainedLock,
          wait.retainedAcquisition,
          wait.retainedAcquisitionOrder,
          wait.waitOrder,
          wait.location,
        ]),
        wait,
      );
    }
    for (const wait of uniqueWaits.values()) {
      if (
        !wait.associatedMutexReleasedBeforeWait ||
        wait.retainedLock === undefined ||
        wait.retainedAcquisition === undefined ||
        wait.retainedAcquisitionOrder === undefined ||
        wait.retainedAcquisitionOrder >= wait.waitOrder
      )
        continue;
      for (const notifier of notifiers) {
        if (
          notifier.condition !== wait.condition ||
          notifier.acquiredLock !== wait.retainedLock ||
          notifier.acquisition === undefined ||
          notifier.acquisitionOrder === undefined ||
          notifier.acquisitionOrder >= notifier.signalOrder
        )
          continue;
        findings.push({
          actor: wait.actor,
          condition: wait.condition,
          associatedMutex: wait.associatedMutex,
          retainedLock: wait.retainedLock,
          wait: { ...wait.location },
          retainedAcquisition: { ...wait.retainedAcquisition },
          notifier: {
            actor: notifier.actor,
            pathId: notifier.pathId,
            acquisition: { ...notifier.acquisition },
            signal: { ...notifier.signal },
          },
          evidenceLevel: 'model_inferred',
        });
        break;
      }
    }
  }
  findings.sort(
    (a, b) =>
      compareText(a.condition, b.condition) ||
      compareText(a.actor, b.actor) ||
      compareText(a.retainedLock, b.retainedLock) ||
      compareText(a.notifier.pathId, b.notifier.pathId),
  );

  const inconclusive = !snapshot.complete || !snapshot.notifierCoverageComplete || unknownOwnership;
  const summary = inconclusive
    ? 'Wait or notifier coverage is incomplete; retained-lock wait analysis is inconclusive.'
    : findings.length === 0
      ? 'Complete wait and notifier observations contain no qualifying retained-lock wait.'
      : `Observed ${findings.length} possible retained-lock condition wait${findings.length === 1 ? '' : 's'} with a matching notifying path.`;
  return Object.freeze({
    complete: snapshot.complete,
    notifierCoverageComplete: snapshot.notifierCoverageComplete,
    inconclusive,
    evidenceLevel: 'model_inferred',
    findings: Object.freeze(findings.map((finding) => Object.freeze(finding))),
    summary,
  });
}
