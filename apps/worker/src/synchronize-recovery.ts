import {
  observeSynchronize,
  releaseSynchronize,
  type SynchronizeObservation,
  type SynchronizeState,
} from './synchronize-window.js';

export type { SynchronizeObservation, SynchronizeState } from './synchronize-window.js';

export type SynchronizeRecoveryScope = Pick<
  SynchronizeObservation,
  'tenant' | 'repository' | 'pullRequest'
>;

export interface SynchronizeRunIntent {
  key: string;
  observation: SynchronizeObservation;
  releasedAt: number;
}

/** Implementations must serialize transactions per scope and commit state and intents atomically. */
export interface SynchronizeRecoveryTransaction {
  getState(): SynchronizeState | undefined;
  putState(state: SynchronizeState): void;
  insertIntent(intent: SynchronizeRunIntent): void;
}

export interface SynchronizeRecoveryStore {
  transact<T>(
    scope: SynchronizeRecoveryScope,
    operation: (transaction: SynchronizeRecoveryTransaction) => T,
  ): Promise<T>;
  listStates(): Promise<SynchronizeState[]>;
}

function scopeOf(observation: SynchronizeObservation): SynchronizeRecoveryScope {
  return {
    tenant: observation.tenant,
    repository: observation.repository,
    pullRequest: observation.pullRequest,
  };
}

function intentKey(observation: SynchronizeObservation): string {
  return JSON.stringify([
    observation.tenant,
    observation.repository,
    observation.pullRequest,
    observation.order,
    observation.head,
  ]);
}

/**
 * Opt-in persistence adapter for quiet-window decisions. It records intents only;
 * it does not enqueue or execute them.
 */
export class SynchronizeRecoveryCoordinator {
  constructor(private readonly store: SynchronizeRecoveryStore) {}

  async observe(
    observation: SynchronizeObservation,
    now: number,
    quietMs?: number,
  ): Promise<SynchronizeState> {
    return this.store.transact(scopeOf(observation), (transaction) => {
      const state = observeSynchronize(transaction.getState(), observation, now, quietMs);
      transaction.putState(state);
      return state;
    });
  }

  /** Return pending timer snapshots and pass each one to the caller's scheduler. */
  async recover(
    reschedule: (timer: SynchronizeState) => void | Promise<void>,
  ): Promise<SynchronizeState[]> {
    const pending = (await this.store.listStates()).filter((state) => !state.released);
    for (const timer of pending) await reschedule(structuredClone(timer));
    return pending;
  }

  /** Atomically mark a matching release and persist its idempotent run intent. */
  async release(timer: SynchronizeState, now: number): Promise<SynchronizeObservation | undefined> {
    return this.store.transact(scopeOf(timer.observation), (transaction) => {
      const current = transaction.getState();
      if (!current) return undefined;
      const result = releaseSynchronize(current, timer, now);
      if (!result.run) return undefined;
      transaction.putState(result.state);
      transaction.insertIntent({
        key: intentKey(result.run),
        observation: result.run,
        releasedAt: now,
      });
      return result.run;
    });
  }
}
