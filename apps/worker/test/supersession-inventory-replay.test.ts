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

function makeReservation(runId: string): SupersededReservationResult {
  return {
    reservationId: `reservation-${runId}`,
    status: 'settled',
    settlementId: `settlement-${runId}`,
    action: 'settled',
  };
}

describe('supersession inventory replay', () => {
  it('deduplicates reordered exact repeats, preserves distinct runs sharing a head, handles pending drain and retry without duplicate reservation release', async () => {
    const current: SynchronizeObservation = {
      tenant: 'tenant-a',
      repository: 'repo-a',
      pullRequest: 7,
      order: 3,
      head: 'sha-current',
    };
    const staleOne: ModelCallRun = {
      tenantId: current.tenant,
      repositoryId: current.repository,
      pullNumber: 7,
      runId: 'run-1',
      headSha: 'sha-old-1',
    };
    const staleTwoSharedHead: ModelCallRun = {
      ...staleOne,
      runId: 'run-2',
    };
    const staleThreePending: ModelCallRun = {
      ...staleOne,
      runId: 'run-3',
      headSha: 'sha-old-2',
    };
    const currentRun: ModelCallRun = {
      ...staleOne,
      runId: 'run-current',
      headSha: current.head,
    };
    const otherPrRun: ModelCallRun = {
      ...staleOne,
      pullNumber: 8,
      runId: 'run-other-pr',
      headSha: 'sha-old-1',
    };

    const obsOne: SynchronizeObservation = {
      tenant: current.tenant,
      repository: current.repository,
      pullRequest: 7,
      order: 1,
      head: staleOne.headSha,
    };
    const obsThree: SynchronizeObservation = {
      tenant: current.tenant,
      repository: current.repository,
      pullRequest: 7,
      order: 2,
      head: staleThreePending.headSha,
    };
    const obsOtherPr: SynchronizeObservation = {
      tenant: current.tenant,
      repository: current.repository,
      pullRequest: 8,
      order: 1,
      head: otherPrRun.headSha,
    };

    // Reordered duplicates alongside distinct run sharing a head, current head, and other PR.
    const inventory: TrustedSynchronizeRun[] = [
      { run: { ...staleThreePending }, observation: { ...obsThree } },
      { run: { ...staleOne }, observation: { ...obsOne } },
      { run: { ...otherPrRun }, observation: { ...obsOtherPr } },
      { run: { ...staleTwoSharedHead }, observation: { ...obsOne } },
      { run: { ...currentRun }, observation: { ...current } },
      { run: { ...staleOne }, observation: { ...obsOne } },
      { run: { ...staleThreePending }, observation: { ...obsThree } },
      { run: { ...staleTwoSharedHead }, observation: { ...obsOne } },
      { run: { ...currentRun }, observation: { ...current } },
      { run: { ...otherPrRun }, observation: { ...obsOtherPr } },
    ];

    let pendingReady = false;
    const verify = vi.fn(async (binding: ModelCallRun): Promise<SupersessionConfirmation> => {
      const usageComplete = binding.runId !== staleThreePending.runId || pendingReady;
      return {
        ...binding,
        outcome: 'cancelled',
        stale: true,
        usageComplete,
      };
    });
    const settleCalls: string[] = [];
    const settle = vi.fn(async (request): Promise<SupersededReservationResult[]> => {
      settleCalls.push(request.runId);
      return [makeReservation(request.runId)];
    });

    const settlement = createSupersessionSettlement({ verify, settle });
    const store = memoryStore();
    const recovery = new SynchronizeRecoveryCoordinator(store);
    const replay = createSynchronizeCancelReplay({ settlement, inventory });

    const callOneDone = deferred<string>();
    const callTwoDone = deferred<string>();
    const callThreeDone = deferred<string>();
    const currentDone = deferred<string>();
    const otherPrDone = deferred<string>();

    let signalOne!: AbortSignal;
    let signalTwo!: AbortSignal;
    let signalThree!: AbortSignal;
    let signalCurrent!: AbortSignal;
    let signalOtherPr!: AbortSignal;

    const callOne = settlement.execute(staleOne, async (signal) => {
      signalOne = signal;
      await callOneDone.promise;
      return 'one';
    });
    const callTwo = settlement.execute(staleTwoSharedHead, async (signal) => {
      signalTwo = signal;
      await callTwoDone.promise;
      return 'two';
    });
    const callThree = settlement.execute(staleThreePending, async (signal) => {
      signalThree = signal;
      await callThreeDone.promise;
      return 'three';
    });
    const callCurrent = settlement.execute(currentRun, async (signal) => {
      signalCurrent = signal;
      await currentDone.promise;
      return 'current';
    });
    const callOtherPr = settlement.execute(otherPrRun, async (signal) => {
      signalOtherPr = signal;
      await otherPrDone.promise;
      return 'other';
    });

    await recovery.observe(obsOne, 100, 0);
    await recovery.observe(obsThree, 100, 0);
    await recovery.observe(current, 100, 0);
    const states = await recovery.recover(() => {});
    const released = await recovery.release(states[0]!, 100);
    expect(released).toEqual(current);
    if (!released) throw new Error('Expected current synchronize release');

    const firstReplayPromise = replay({ observation: released, releasedAt: 100 }, 101, 1_000);

    expect(signalOne.aborted).toBe(true);
    expect(signalTwo.aborted).toBe(true);
    expect(signalThree.aborted).toBe(true);
    expect(signalCurrent.aborted).toBe(false);
    expect(signalOtherPr.aborted).toBe(false);
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();

    callOneDone.resolve('one');
    callTwoDone.resolve('two');
    callThreeDone.resolve('three');
    await Promise.all([callOne, callTwo, callThree]);

    const firstResult = await firstReplayPromise;
    expect(firstResult.selected).toEqual([staleThreePending, staleOne, staleTwoSharedHead]);
    expect(firstResult.results).toHaveLength(3);
    expect(firstResult.results[0]).toEqual({ kind: 'pending' });
    expect(firstResult.results[1]).toEqual({
      kind: 'settled',
      reservations: [makeReservation(staleOne.runId)],
    });
    expect(firstResult.results[2]).toEqual({
      kind: 'settled',
      reservations: [makeReservation(staleTwoSharedHead.runId)],
    });
    expect(firstResult.pending).toEqual([staleThreePending]);
    expect(verify).toHaveBeenCalledTimes(3);
    expect(settleCalls.sort()).toEqual(['run-1', 'run-2']);

    // Retry the pending run through the settlement coordinator after usage completes.
    pendingReady = true;
    const retriedPending = await settlement.retry(staleThreePending);
    expect(retriedPending).toEqual({
      kind: 'settled',
      reservations: [makeReservation(staleThreePending.runId)],
    });
    const retryResult = await replay({ observation: released, releasedAt: 100 }, 102, 1_000);
    expect(retryResult.selected).toEqual([staleThreePending, staleOne, staleTwoSharedHead]);
    expect(retryResult.results).toEqual([
      { kind: 'settled', reservations: [makeReservation(staleThreePending.runId)] },
      { kind: 'settled', reservations: [makeReservation(staleOne.runId)] },
      { kind: 'settled', reservations: [makeReservation(staleTwoSharedHead.runId)] },
    ]);
    expect(retryResult.pending).toEqual([]);
    expect(verify).toHaveBeenCalledTimes(4);
    expect(settleCalls.sort()).toEqual(['run-1', 'run-2', 'run-3']);
    expect(signalCurrent.aborted).toBe(false);
    expect(signalOtherPr.aborted).toBe(false);

    currentDone.resolve('current');
    otherPrDone.resolve('other');
    await Promise.all([callCurrent, callOtherPr]);
  });

  it('refuses conflicting order evidence for the same run binding before starting cancellations', async () => {
    const releaseObs: SynchronizeObservation = {
      tenant: 'tenant-a',
      repository: 'repo-a',
      pullRequest: 7,
      order: 3,
      head: 'sha-current',
    };
    const staleRun: ModelCallRun = {
      tenantId: releaseObs.tenant,
      repositoryId: releaseObs.repository,
      pullNumber: releaseObs.pullRequest,
      runId: 'run-conflict',
      headSha: 'sha-old',
    };
    const otherStaleRun: ModelCallRun = {
      ...staleRun,
      runId: 'run-other-stale',
      headSha: 'sha-older',
    };

    const verify = vi.fn(async (binding: ModelCallRun): Promise<SupersessionConfirmation> => ({
      ...binding,
      outcome: 'cancelled',
      stale: true,
      usageComplete: true,
    }));
    const settle = vi.fn(async (): Promise<SupersededReservationResult[]> => []);
    const settlement = createSupersessionSettlement({ verify, settle });

    const straddlingConflict = createSynchronizeCancelReplay({
      settlement,
      inventory: [
        {
          run: otherStaleRun,
          observation: { ...releaseObs, order: 1, head: otherStaleRun.headSha },
        },
        { run: staleRun, observation: { ...releaseObs, order: 2, head: staleRun.headSha } },
        { run: staleRun, observation: { ...releaseObs, order: 4, head: staleRun.headSha } },
      ],
    });

    const otherDone = deferred<string>();
    const conflictDone = deferred<string>();
    let otherSignal!: AbortSignal;
    let conflictSignal!: AbortSignal;

    const otherCall = settlement.execute(otherStaleRun, async (signal) => {
      otherSignal = signal;
      await otherDone.promise;
      return 'other';
    });
    const conflictCall = settlement.execute(staleRun, async (signal) => {
      conflictSignal = signal;
      await conflictDone.promise;
      return 'conflict';
    });

    await expect(
      straddlingConflict({ observation: releaseObs, releasedAt: 100 }, 101, 1_000),
    ).rejects.toThrow(/conflict/i);

    expect(otherSignal.aborted).toBe(false);
    expect(conflictSignal.aborted).toBe(false);
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();

    const bothStaleConflict = createSynchronizeCancelReplay({
      settlement,
      inventory: [
        { run: staleRun, observation: { ...releaseObs, order: 1, head: staleRun.headSha } },
        { run: staleRun, observation: { ...releaseObs, order: 2, head: staleRun.headSha } },
      ],
    });

    await expect(
      bothStaleConflict({ observation: releaseObs, releasedAt: 100 }, 101, 1_000),
    ).rejects.toThrow(/conflict/i);

    expect(otherSignal.aborted).toBe(false);
    expect(conflictSignal.aborted).toBe(false);
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();

    otherDone.resolve('other');
    conflictDone.resolve('conflict');
    await Promise.all([otherCall, conflictCall]);
  });

  it('ignores mismatched bindings without treating them as conflicts for a valid binding', async () => {
    const releaseObs: SynchronizeObservation = {
      tenant: 'tenant-a',
      repository: 'repo-a',
      pullRequest: 7,
      order: 3,
      head: 'sha-current',
    };
    const staleRun: ModelCallRun = {
      tenantId: releaseObs.tenant,
      repositoryId: releaseObs.repository,
      pullNumber: releaseObs.pullRequest,
      runId: 'run-1',
      headSha: 'sha-old',
    };
    const verify = vi.fn(async (binding: ModelCallRun): Promise<SupersessionConfirmation> => ({
      ...binding,
      outcome: 'cancelled',
      stale: true,
      usageComplete: true,
    }));
    const settle = vi.fn(async (request): Promise<SupersededReservationResult[]> => [
      makeReservation(request.runId),
    ]);
    const settlement = createSupersessionSettlement({ verify, settle });
    const replay = createSynchronizeCancelReplay({
      settlement,
      inventory: [
        { run: staleRun, observation: { ...releaseObs, order: 1, head: staleRun.headSha } },
        { run: staleRun, observation: { ...releaseObs, order: 4, head: 'sha-mismatched' } },
      ],
    });

    const result = await replay({ observation: releaseObs, releasedAt: 100 }, 101, 1_000);
    expect(result.selected).toEqual([staleRun]);
    expect(result.results).toEqual([
      { kind: 'settled', reservations: [makeReservation(staleRun.runId)] },
    ]);
    expect(result.pending).toEqual([]);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
  });
});
