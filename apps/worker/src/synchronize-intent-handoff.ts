import type { SynchronizeObservation, SynchronizeState } from './synchronize-window.js';
import type { SynchronizeRunIntent } from './synchronize-recovery.js';
import type { SynchronizeRecoveryScope } from './synchronize-recovery.js';

export interface SynchronizeIntentTransaction {
  getState(): SynchronizeState | undefined;
  getIntent(key: string): SynchronizeRunIntent | undefined;
}

/** The transaction must read current state and the keyed intent from one serialized snapshot. */
export interface SynchronizeIntentStore {
  listIntents(): Promise<SynchronizeRunIntent[]>;
  transact<T>(
    scope: SynchronizeRecoveryScope,
    operation: (transaction: SynchronizeIntentTransaction) => T,
  ): Promise<T>;
}

export interface SynchronizeAdmission {
  admit(
    observation: SynchronizeObservation,
    idempotencyKey: string,
  ): Promise<'admitted' | 'reused'>;
}

export type SynchronizeHandoffResult =
  { key: string; status: 'stale' } | { key: string; status: 'admitted' | 'reused' };

function scopeOf(observation: SynchronizeObservation): SynchronizeRecoveryScope {
  return {
    tenant: observation.tenant,
    repository: observation.repository,
    pullRequest: observation.pullRequest,
  };
}

function keyOf(observation: SynchronizeObservation): string {
  return JSON.stringify([
    observation.tenant,
    observation.repository,
    observation.pullRequest,
    observation.order,
    observation.head,
  ]);
}

function sameObservation(a: SynchronizeObservation, b: SynchronizeObservation): boolean {
  return (
    a.tenant === b.tenant &&
    a.repository === b.repository &&
    a.pullRequest === b.pullRequest &&
    a.order === b.order &&
    a.head === b.head
  );
}

/** Opt-in handoff. Retries are safe when admission honors the stable idempotency key. */
export class SynchronizeIntentHandoff {
  constructor(
    private readonly store: SynchronizeIntentStore,
    private readonly admission: SynchronizeAdmission,
  ) {}

  async drain(): Promise<SynchronizeHandoffResult[]> {
    const intents = await this.store.listIntents();
    const results: SynchronizeHandoffResult[] = [];
    for (const intent of intents) {
      const captured = structuredClone(intent);
      const current = await this.store.transact(scopeOf(captured.observation), (transaction) => {
        const stored = transaction.getIntent(captured.key);
        const state = transaction.getState();
        return (
          stored !== undefined &&
          stored.key === keyOf(captured.observation) &&
          sameObservation(stored.observation, captured.observation) &&
          state?.released === true &&
          sameObservation(state.observation, captured.observation)
        );
      });
      if (!current) {
        results.push({ key: captured.key, status: 'stale' });
        continue;
      }
      const status = await this.admission.admit(
        structuredClone(captured.observation),
        captured.key,
      );
      results.push({ key: captured.key, status });
    }
    return results;
  }
}
