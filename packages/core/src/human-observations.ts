import type { HumanGateSignal } from './workflow-human-gate.js';

export interface HumanGateObservation {
  /** Serialized integer milliseconds from the caller's trusted clock. */
  readonly at: number;
  readonly signal?: HumanGateSignal;
}

function snapshotSignal(signal: unknown): HumanGateSignal | undefined {
  if (signal === undefined) return undefined;
  if (signal === null || typeof signal !== 'object') {
    throw new Error('Invalid gate signal');
  }
  const raw = signal as {
    runId?: unknown;
    nodeId?: unknown;
    roleCheck?: unknown;
  };
  const runId = raw.runId;
  const nodeId = raw.nodeId;
  const rawRoleCheck = raw.roleCheck;
  const roleCheck =
    rawRoleCheck !== null && typeof rawRoleCheck === 'object'
      ? {
          role: (rawRoleCheck as { role?: unknown }).role,
          allowed: (rawRoleCheck as { allowed?: unknown }).allowed,
        }
      : undefined;
  return {
    runId,
    nodeId,
    roleCheck,
  } as HumanGateSignal;
}

/**
 * Capture a dense observation batch once so timestamp validation, ordering,
 * gate start, and transitions all observe the same immutable snapshot.
 */
export function snapshotObservations(
  observations: readonly HumanGateObservation[],
): HumanGateObservation[] {
  if (!Array.isArray(observations)) {
    throw new Error('Observations must be an array');
  }
  const length = observations.length;
  const snapshot: HumanGateObservation[] = [];
  let previousAt: number | undefined;

  for (let index = 0; index < length; index += 1) {
    if (!Object.hasOwn(observations, index)) {
      throw new Error('Observation batch must be dense');
    }
    const raw = observations[index];
    if (raw === null || typeof raw !== 'object') {
      throw new Error('Invalid gate observation');
    }
    const at = raw.at;
    if (!Number.isSafeInteger(at) || at < 0) {
      throw new Error('Invalid gate time');
    }
    if (previousAt !== undefined && at < previousAt) {
      throw new Error('Observation time precedes previous observation');
    }
    previousAt = at;

    const signal = snapshotSignal(raw.signal);
    snapshot.push(signal === undefined ? { at } : { at, signal });
  }

  return snapshot;
}
