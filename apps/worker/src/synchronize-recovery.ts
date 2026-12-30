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
    const scope = scopeOf(observation);
    const capturedObservation = structuredClone(observation);
    const capturedNow = now;
    const capturedQuietMs = quietMs;
    return this.store.transact(scope, (transaction) => {
      const state = observeSynchronize(
        transaction.getState(),
        capturedObservation,
        capturedNow,
        capturedQuietMs,
      );
      transaction.putState(structuredClone(state));
      return structuredClone(state);
    });
  }

  /** Return pending timer snapshots and pass each one to the caller's scheduler. */
  async recover(
    reschedule: (timer: SynchronizeState) => void | Promise<void>,
  ): Promise<SynchronizeState[]> {
    const pending = (await this.store.listStates())
      .filter((state) => !state.released)
      .map((state) => structuredClone(state));
    const failures: unknown[] = [];
    for (const timer of pending) {
      try {
        await reschedule(structuredClone(timer));
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, 'One or more synchronize timers failed to reschedule');
    }
    return pending.map((state) => structuredClone(state));
  }

  /** Atomically mark a matching release and persist its idempotent run intent. */
  async release(timer: SynchronizeState, now: number): Promise<SynchronizeObservation | undefined> {
    const scope = scopeOf(timer.observation);
    const capturedTimer = structuredClone(timer);
    const capturedNow = now;
    return this.store.transact(scope, (transaction) => {
      const current = transaction.getState();
      if (!current) return undefined;
      const result = releaseSynchronize(current, capturedTimer, capturedNow);
      if (!result.run) return undefined;
      transaction.putState(structuredClone(result.state));
      transaction.insertIntent({
        key: intentKey(result.run),
        observation: structuredClone(result.run),
        releasedAt: capturedNow,
      });
      return structuredClone(result.run);
    });
  }
}
