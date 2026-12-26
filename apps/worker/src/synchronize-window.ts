/** All inputs are trusted, already authenticated observations from one ordering source. */
export interface SynchronizeObservation {
  tenant: string;
  repository: string;
  pullRequest: number;
  order: number;
  head: string;
}

export interface SynchronizeState {
  observation: SynchronizeObservation;
  deadline: number;
  released: boolean;
}

export const DEFAULT_SYNCHRONIZE_QUIET_MS = 90_000;

function validInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function validateObservation(value: SynchronizeObservation): void {
  if (
    !value.tenant ||
    !value.repository ||
    !value.head ||
    !Number.isSafeInteger(value.pullRequest) ||
    value.pullRequest < 1 ||
    !validInteger(value.order)
  ) {
    throw new Error('Invalid synchronize observation');
  }
}

function sameScope(a: SynchronizeObservation, b: SynchronizeObservation): boolean {
  return a.tenant === b.tenant && a.repository === b.repository && a.pullRequest === b.pullRequest;
}

/** Returns a new state for a newer observation; does not schedule a timer. */
export function observeSynchronize(
  state: SynchronizeState | undefined,
  observation: SynchronizeObservation,
  now: number,
  quietMs = DEFAULT_SYNCHRONIZE_QUIET_MS,
): SynchronizeState {
  validateObservation(observation);
  if (!validInteger(now) || !validInteger(quietMs)) {
    throw new Error('Invalid synchronize timing');
  }
  if (state) {
    if (!sameScope(state.observation, observation)) throw new Error('Synchronize scope mismatch');
    if (observation.order < state.observation.order) return state;
    if (observation.order === state.observation.order) {
      if (observation.head !== state.observation.head)
        throw new Error('Conflicting synchronize observation');
      return state;
    }
  }
  if (!validInteger(now + quietMs)) throw new Error('Invalid synchronize timing');
  return { observation: { ...observation }, deadline: now + quietMs, released: false };
}

/** A timer carries the state captured at scheduling; only its identity and deadline are used. */
export function releaseSynchronize(
  state: SynchronizeState,
  timer: SynchronizeState,
  now: number,
): { state: SynchronizeState; run?: SynchronizeObservation } {
  if (!validInteger(now)) throw new Error('Invalid synchronize timing');
  if (
    state.released ||
    !sameScope(state.observation, timer.observation) ||
    state.observation.order !== timer.observation.order ||
    state.observation.head !== timer.observation.head ||
    state.deadline !== timer.deadline ||
    now < state.deadline
  ) {
    return { state };
  }
  return { state: { ...state, released: true }, run: { ...state.observation } };
}
