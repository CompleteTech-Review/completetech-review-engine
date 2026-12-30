import { describe, expect, it, vi } from 'vitest';
import type { SupersededReservationResult } from '@ctr/db';
import {
  createSynchronizeCancelReplay,
  type TrustedSynchronizeRun,
} from '../src/synchronize-cancel-replay.js';
import {
  createSupersessionSettlement,
  type SupersessionConfirmation,
} from '../src/supersession-settlement.js';
import {
  SynchronizeRecoveryCoordinator,
  type SynchronizeRecoveryStore,
  type SynchronizeRecoveryTransaction,
} from '../src/synchronize-recovery.js';
import type { SynchronizeObservation, SynchronizeState } from '../src/synchronize-window.js';
import type { ModelCallRun } from '../src/supersede-model-calls.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => (resolve = yes));
  return { promise, resolve };
}

function memoryStore(): SynchronizeRecoveryStore {
  const states = new Map<string, SynchronizeState>();
  const intents = new Map<string, unknown>();
  const scopeKey = (scope: { tenant: string; repository: string; pullRequest: number }) =>
    JSON.stringify([scope.tenant, scope.repository, scope.pullRequest]);
  return {
    async transact(scope, operation) {
      const key = scopeKey(scope);
      const pendingState = states.get(key);
      let nextState = pendingState;
      const transaction: SynchronizeRecoveryTransaction = {
        getState: () => nextState,
        putState: (state) => {
          nextState = structuredClone(state);
        },
        insertIntent: (intent) => {
          intents.set(intent.key, structuredClone(intent));
        },
      };
      const result = operation(transaction);
      if (nextState) states.set(key, nextState);
      return result;
    },
    async listStates() {
      return [...states.values()].map((state) => structuredClone(state));
    },
  };
}

describe('synchronize cancel replay', () => {
  it('selects only stale runs in the released scope, cancels calls, waits for drain, and settles once', async () => {
    const current: SynchronizeObservation = {
      tenant: 'tenant-a',
      repository: 'repo-a',
      pullRequest: 7,
      order: 3,
      head: 'sha-current',
    };
    const oldOne: ModelCallRun = {
      tenantId: current.tenant,
      repositoryId: current.repository,
      pullNumber: 7,
      runId: 'run-1',
      headSha: 'sha-old-1',
    };
    const oldTwo: ModelCallRun = { ...oldOne, runId: 'run-2', headSha: 'sha-old-2' };
    const otherPr: ModelCallRun = {
      ...oldOne,
      pullNumber: 8,
      runId: 'run-other',
      headSha: 'sha-old-1',
    };
    const unrelatedCallDone = deferred<string>();
    const blockedCallDone = deferred<string>();
    const secondCallDone = deferred<string>();
    const reservation: SupersededReservationResult = {
      reservationId: 'reservation-1',
      status: 'settled',
      settlementId: 'settlement-1',
      action: 'settled',
    };
    const verify = vi.fn(async (binding: ModelCallRun): Promise<SupersessionConfirmation> => ({
      ...binding,
      outcome: 'cancelled',
      stale: true,
      usageComplete: true,
    }));
    const settle = vi.fn(async (): Promise<SupersededReservationResult[]> => [reservation]);
    const settlement = createSupersessionSettlement({ verify, settle });
    const store = memoryStore();
    const recovery = new SynchronizeRecoveryCoordinator(store);
    const prior = [oldOne, oldTwo, otherPr];
    const inventory: TrustedSynchronizeRun[] = prior.map((run, index) => ({
      run,
      observation: {
        tenant: run.tenantId,
        repository: run.repositoryId,
        pullRequest: run.pullNumber,
        order: index < 2 ? index + 1 : 1,
        head: run.headSha,
      },
    }));
    const replay = createSynchronizeCancelReplay({ settlement, inventory });
    let oldOneSignal!: AbortSignal;
    let oldTwoSignal!: AbortSignal;
    const oldOneCall = settlement.execute(oldOne, async (signal) => {
      oldOneSignal = signal;
      await blockedCallDone.promise;
      return 'late';
    });
    const oldTwoCall = settlement.execute(oldTwo, async (signal) => {
      oldTwoSignal = signal;
      await secondCallDone.promise;
      return 'done';
    });
    const otherCall = settlement.execute(otherPr, () => unrelatedCallDone.promise);
    await recovery.observe({ ...current, order: 1, head: oldOne.headSha }, 100, 0);
    await recovery.observe({ ...current, order: 2, head: oldTwo.headSha }, 100, 0);
    await recovery.observe(current, 100, 0);
    const states = await recovery.recover(() => {});
    const released = await recovery.release(states[0]!, 100);
    expect(released).toEqual(current);
    if (!released) throw new Error('Expected current synchronize release');

    const replayPromise = replay({ observation: released, releasedAt: 100 }, 101, 1_000);
    expect(oldOneSignal.aborted).toBe(true);
    expect(oldTwoSignal.aborted).toBe(true);
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    blockedCallDone.resolve('late');
    secondCallDone.resolve('done');
    await Promise.all([oldOneCall, oldTwoCall]);
    const result = await replayPromise;
    expect(result.selected).toEqual([oldOne, oldTwo]);
    expect(verify).toHaveBeenCalledTimes(2);
    expect(settle).toHaveBeenCalledTimes(2);
    expect(await replay({ observation: released, releasedAt: 100 }, 102, 1_000)).toEqual(result);
    expect(settle).toHaveBeenCalledTimes(2);
    unrelatedCallDone.resolve('unrelated');
    await otherCall;
  });

  it('rejects stale release evidence and leaves incomplete usage pending', async () => {
    const observation: SynchronizeObservation = {
      tenant: 'tenant-a',
      repository: 'repo-a',
      pullRequest: 9,
      order: 2,
      head: 'current',
    };
    const run: ModelCallRun = {
      tenantId: 'tenant-a',
      repositoryId: 'repo-a',
      pullNumber: 9,
      runId: 'old',
      headSha: 'prior',
    };
    const verify = vi.fn(async (binding: ModelCallRun): Promise<SupersessionConfirmation> => ({
      ...binding,
      outcome: 'cancelled',
      stale: true,
      usageComplete: false,
    }));
    const settle = vi.fn(async () => []);
    const settlement = createSupersessionSettlement({ verify, settle });
    const replay = createSynchronizeCancelReplay({
      settlement,
      inventory: [{ run, observation: { ...observation, order: 1, head: run.headSha } }],
    });
    await expect(replay({ observation, releasedAt: 10 }, 20_000, 100)).rejects.toThrow(/fresh/i);
    expect(verify).not.toHaveBeenCalled();
    const result = await replay({ observation, releasedAt: 10 }, 20, 100);
    expect(result.pending).toEqual([run]);
    expect(settle).not.toHaveBeenCalled();
  });
});
