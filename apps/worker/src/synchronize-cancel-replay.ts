import type { SynchronizeObservation } from './synchronize-window.js';
import type { ModelCallRun } from './supersede-model-calls.js';
import type { SettlementResult } from './supersession-settlement.js';
import type { createSupersessionSettlement } from './supersession-settlement.js';

/** A trusted inventory entry binds an already-authorized run to its synchronize identity. */
export interface TrustedSynchronizeRun {
  run: ModelCallRun;
  observation: SynchronizeObservation;
}

export interface ReleasedSynchronizeObservation {
  observation: SynchronizeObservation;
  releasedAt: number;
}

export interface SynchronizeCancelReplayResult {
  selected: ModelCallRun[];
  results: SettlementResult[];
  pending: ModelCallRun[];
}

type SettlementCoordinator = ReturnType<typeof createSupersessionSettlement>;

function sameScope(a: SynchronizeObservation, b: SynchronizeObservation): boolean {
  return a.tenant === b.tenant && a.repository === b.repository && a.pullRequest === b.pullRequest;
}

function sameObservation(a: SynchronizeObservation, b: SynchronizeObservation): boolean {
  return sameScope(a, b) && a.order === b.order && a.head === b.head;
}

function runKey(run: ModelCallRun): string {
  return JSON.stringify([run.tenantId, run.repositoryId, run.pullNumber, run.runId, run.headSha]);
}

function matchesRun(entry: TrustedSynchronizeRun): boolean {
  return (
    entry.run.tenantId === entry.observation.tenant &&
    entry.run.repositoryId === entry.observation.repository &&
    entry.run.pullNumber === entry.observation.pullRequest &&
    entry.run.headSha === entry.observation.head
  );
}

/**
 * Opt-in adapter for replaying supersession after a current synchronize release.
 * Inventory and observations must already be authenticated by the caller.
 */
export function createSynchronizeCancelReplay(input: {
  settlement: SettlementCoordinator;
  inventory: readonly TrustedSynchronizeRun[];
}) {
  const inventory = input.inventory.map((entry) => ({
    run: Object.freeze({ ...entry.run }),
    observation: Object.freeze({ ...entry.observation }),
  }));

  return async function replay(
    release: ReleasedSynchronizeObservation,
    now: number,
    maxAgeMs: number,
  ): Promise<SynchronizeCancelReplayResult> {
    const { observation, releasedAt } = release;
    if (
      !Number.isSafeInteger(now) ||
      now < 0 ||
      !Number.isSafeInteger(releasedAt) ||
      releasedAt < 0 ||
      !Number.isSafeInteger(maxAgeMs) ||
      maxAgeMs < 0 ||
      releasedAt > now ||
      now - releasedAt > maxAgeMs
    ) {
      throw new Error('Synchronize release is not fresh');
    }
    if (
      !observation.tenant ||
      !observation.repository ||
      !Number.isSafeInteger(observation.pullRequest) ||
      observation.pullRequest < 1 ||
      !Number.isSafeInteger(observation.order) ||
      observation.order < 0 ||
      !observation.head
    ) {
      throw new Error('Invalid released synchronize observation');
    }

    const normalized = new Map<string, TrustedSynchronizeRun>();
    for (const entry of inventory) {
      if (!matchesRun(entry) || !sameScope(entry.observation, observation)) continue;
      const key = runKey(entry.run);
      const existing = normalized.get(key);
      if (existing) {
        if (!sameObservation(existing.observation, entry.observation)) {
          throw new Error('Conflicting synchronize order evidence for model call run');
        }
        continue;
      }
      normalized.set(key, entry);
    }

    const selected = [...normalized.values()]
      .filter(
        (entry) =>
          entry.observation.order < observation.order &&
          entry.observation.head !== observation.head,
      )
      .map((entry) => ({ ...entry.run }));

    // Check scope and freshness again at the cancellation boundary for every candidate.
    for (const run of selected) {
      if (
        !sameScope(observation, {
          tenant: run.tenantId,
          repository: run.repositoryId,
          pullRequest: run.pullNumber,
          order: observation.order,
          head: observation.head,
        }) ||
        now - releasedAt > maxAgeMs
      ) {
        throw new Error('Synchronize release is not fresh for run scope');
      }
    }
    const results = await Promise.all(selected.map((run) => input.settlement.supersede(run)));
    return {
      selected: selected.map((run) => ({ ...run })),
      results: results.map((result) => structuredClone(result)),
      pending: selected
        .filter((_, index) => results[index]?.kind === 'pending')
        .map((run) => ({ ...run })),
    };
  };
}
