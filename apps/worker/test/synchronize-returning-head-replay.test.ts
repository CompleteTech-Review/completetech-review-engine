import { describe, expect, it, vi } from 'vitest';
import type { SupersededReservationResult, SupersededSettlementRequest } from '@ctr/db';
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
  type SynchronizeRecoveryScope,
  type SynchronizeRecoveryStore,
  type SynchronizeRecoveryTransaction,
  type SynchronizeRunIntent,
} from '../src/synchronize-recovery.js';
import {
  DEFAULT_SYNCHRONIZE_QUIET_MS,
  type SynchronizeObservation,
  type SynchronizeState,
} from '../src/synchronize-window.js';
import type { ModelCallRun } from '../src/supersede-model-calls.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class ControlledClock {
  private current: number;

  constructor(initial: number) {
    this.current = initial;
  }

  now(): number {
    return this.current;
  }

  set(value: number): number {
    if (value < this.current) {
      throw new Error('Controlled clock cannot move backward');
    }
    this.current = value;
    return this.current;
  }
}

interface StoredScope {
  state?: SynchronizeState;
  intents: Map<string, SynchronizeRunIntent>;
}

function createMemoryRecoveryStore() {
  const scopes = new Map<string, StoredScope>();
  const scopeKey = (scope: SynchronizeRecoveryScope) =>
    JSON.stringify([scope.tenant, scope.repository, scope.pullRequest]);

  const store: SynchronizeRecoveryStore = {
    async transact(scope, operation) {
      const key = scopeKey(scope);
      const before = scopes.get(key) ?? { intents: new Map<string, SynchronizeRunIntent>() };
      const staged: StoredScope = {
        ...(before.state ? { state: structuredClone(before.state) } : {}),
        intents: new Map(before.intents),
      };
      const tx: SynchronizeRecoveryTransaction = {
        getState: () => staged.state && structuredClone(staged.state),
        putState: (state) => {
          staged.state = structuredClone(state);
        },
        insertIntent: (intent) => {
          if (!staged.intents.has(intent.key)) {
            staged.intents.set(intent.key, structuredClone(intent));
          }
        },
      };
      const result = operation(tx);
      scopes.set(key, staged);
      return result;
    },
    async listStates() {
      return [...scopes.values()].flatMap(({ state }) => (state ? [structuredClone(state)] : []));
    },
  };

  return {
    store,
    intentsFor(scope: SynchronizeRecoveryScope): SynchronizeRunIntent[] {
      return [...(scopes.get(scopeKey(scope))?.intents.values() ?? [])].map((intent) =>
        structuredClone(intent),
      );
    },
    stateFor(scope: SynchronizeRecoveryScope): SynchronizeState | undefined {
      const state = scopes.get(scopeKey(scope))?.state;
      return state ? structuredClone(state) : undefined;
    },
  };
}

class LocalReservationLedger {
  private readonly reservations = new Map<string, { reservationId: string; headSha: string }>();
  private readonly settlements = new Map<string, SupersededReservationResult>();
  readonly settleCalls: SupersededSettlementRequest[] = [];
  failNext: Error | undefined;

  register(runId: string, reservationId: string, headSha: string): void {
    this.reservations.set(runId, { reservationId, headSha });
  }

  async settle(request: SupersededSettlementRequest): Promise<SupersededReservationResult[]> {
    this.settleCalls.push(structuredClone(request));
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = undefined;
      throw error;
    }
    const entry = this.reservations.get(request.runId);
    if (!entry || entry.headSha !== request.headSha || !request.usageComplete) {
      return [];
    }
    const existing = this.settlements.get(entry.reservationId);
    if (existing) {
      return [{ ...existing, action: 'already_closed' }];
    }
    const settled: SupersededReservationResult = {
      reservationId: entry.reservationId,
      status: 'settled',
      settlementId: `settlement-${entry.reservationId}`,
      action: 'settled',
    };
    this.settlements.set(entry.reservationId, settled);
    return [{ ...settled }];
  }

  settledCount(): number {
    return this.settlements.size;
  }

  hasSettled(reservationId: string): boolean {
    return this.settlements.has(reservationId);
  }
}

const primaryScope: SynchronizeRecoveryScope = {
  tenant: 'tenant-a',
  repository: 'repo-a',
  pullRequest: 42,
};

const otherRepoScope: SynchronizeRecoveryScope = {
  tenant: 'tenant-a',
  repository: 'repo-b',
  pullRequest: 42,
};

function makeFixture() {
  const obsA1: SynchronizeObservation = { ...primaryScope, order: 1, head: 'sha-a' };
  const obsB2: SynchronizeObservation = { ...primaryScope, order: 2, head: 'sha-b' };
  const obsA3: SynchronizeObservation = { ...primaryScope, order: 3, head: 'sha-a' };
  const obsOtherRepo: SynchronizeObservation = { ...otherRepoScope, order: 1, head: 'sha-b' };

  const runA1: ModelCallRun = {
    tenantId: primaryScope.tenant,
    repositoryId: primaryScope.repository,
    pullNumber: primaryScope.pullRequest,
    runId: 'run-a-1',
    headSha: 'sha-a',
  };
  const runB: ModelCallRun = {
    tenantId: primaryScope.tenant,
    repositoryId: primaryScope.repository,
    pullNumber: primaryScope.pullRequest,
    runId: 'run-b-2',
    headSha: 'sha-b',
  };
  const runA2: ModelCallRun = {
    tenantId: primaryScope.tenant,
    repositoryId: primaryScope.repository,
    pullNumber: primaryScope.pullRequest,
    runId: 'run-a-2',
    headSha: 'sha-a',
  };
  const runOtherRepo: ModelCallRun = {
    tenantId: otherRepoScope.tenant,
    repositoryId: otherRepoScope.repository,
    pullNumber: otherRepoScope.pullRequest,
    runId: 'run-other-repo',
    headSha: 'sha-b',
  };

  const inventory: TrustedSynchronizeRun[] = [
    { run: runA1, observation: obsA1 },
    { run: runB, observation: obsB2 },
    { run: runA2, observation: obsA3 },
    { run: runOtherRepo, observation: obsOtherRepo },
  ];

  const ledger = new LocalReservationLedger();
  ledger.register(runA1.runId, 'res-a-1', runA1.headSha);
  ledger.register(runB.runId, 'res-b-2', runB.headSha);
  ledger.register(runA2.runId, 'res-a-2', runA2.headSha);
  ledger.register(runOtherRepo.runId, 'res-other-repo', runOtherRepo.headSha);

  return { obsA1, obsB2, obsA3, obsOtherRepo, runA1, runB, runA2, runOtherRepo, inventory, ledger };
}

describe('synchronize returning-head replay (A -> B -> A)', () => {
  it('enforces release order across restart, cancels only stale B, waits for delayed callback, and settles once', async () => {
    const fixture = makeFixture();
    const clock = new ControlledClock(0);
    const backing = createMemoryRecoveryStore();
    const quietMs = DEFAULT_SYNCHRONIZE_QUIET_MS;

    // Observe A -> B -> A on the primary PR and a matching pullNumber on another repository.
    const beforeRestart = new SynchronizeRecoveryCoordinator(backing.store);
    const timerA1 = await beforeRestart.observe(fixture.obsA1, clock.now(), quietMs);
    const timerOtherRepo = await beforeRestart.observe(
      fixture.obsOtherRepo,
      clock.set(10_000),
      quietMs,
    );
    const timerB2 = await beforeRestart.observe(fixture.obsB2, clock.set(20_000), quietMs);
    const timerA3 = await beforeRestart.observe(fixture.obsA3, clock.set(40_000), quietMs);

    // Late out-of-order redelivery of B must not move order or deadline.
    const afterLateB = await beforeRestart.observe(fixture.obsB2, clock.set(50_000), quietMs);
    expect(afterLateB).toEqual(timerA3);
    expect(afterLateB.deadline).toBe(40_000 + quietMs);

    // Restart: instantiate a new coordinator sharing only the store.
    const afterRestart = new SynchronizeRecoveryCoordinator(backing.store);
    const recovered: SynchronizeState[] = [];
    const pending = await afterRestart.recover((timer) => {
      recovered.push(timer);
    });
    expect(recovered).toEqual([timerA3, timerOtherRepo]);
    expect(pending).toEqual([timerA3, timerOtherRepo]);

    // Stale timers and premature firing of the latest timer cannot release.
    clock.set(timerA3.deadline - 1);
    expect(await afterRestart.release(timerA1, clock.now())).toBeUndefined();
    expect(await afterRestart.release(timerB2, clock.now())).toBeUndefined();
    expect(await afterRestart.release(recovered[0]!, clock.now())).toBeUndefined();
    expect(backing.intentsFor(primaryScope)).toEqual([]);

    // Release succeeds at the deadline of the latest observation (order 3, sha-a).
    const releasedAt = clock.set(timerA3.deadline);
    const released = await afterRestart.release(recovered[0]!, releasedAt);
    expect(released).toEqual(fixture.obsA3);
    if (!released) throw new Error('Expected release of order 3 head A');

    // Repeated release of the same or stale timer emits nothing and records one intent.
    expect(await afterRestart.release(recovered[0]!, releasedAt)).toBeUndefined();
    expect(await afterRestart.release(timerB2, clock.set(releasedAt + 1_000))).toBeUndefined();
    expect(backing.intentsFor(primaryScope)).toEqual([
      {
        key: JSON.stringify([
          fixture.obsA3.tenant,
          fixture.obsA3.repository,
          fixture.obsA3.pullRequest,
          fixture.obsA3.order,
          fixture.obsA3.head,
        ]),
        observation: fixture.obsA3,
        releasedAt,
      },
    ]);
    // Other repository with the same pull number stays pending and untouched.
    expect(backing.stateFor(otherRepoScope)?.released).toBe(false);
    expect(backing.intentsFor(otherRepoScope)).toEqual([]);

    const verify = vi.fn(async (binding: ModelCallRun): Promise<SupersessionConfirmation> => ({
      ...binding,
      outcome: 'cancelled',
      stale: true,
      usageComplete: true,
    }));
    const settle = vi.fn((request: SupersededSettlementRequest) => fixture.ledger.settle(request));
    const settlement = createSupersessionSettlement({ verify, settle });
    const replay = createSynchronizeCancelReplay({ settlement, inventory: fixture.inventory });

    const doneA1 = deferred<string>();
    const doneB = deferred<string>();
    const doneA2 = deferred<string>();
    const doneOtherRepo = deferred<string>();

    let signalA1!: AbortSignal;
    let signalB!: AbortSignal;
    let signalA2!: AbortSignal;
    let signalOtherRepo!: AbortSignal;

    const callA1 = settlement.execute(fixture.runA1, async (signal) => {
      signalA1 = signal;
      return doneA1.promise;
    });
    const callB = settlement.execute(fixture.runB, async (signal) => {
      signalB = signal;
      return doneB.promise;
    });
    const callA2 = settlement.execute(fixture.runA2, async (signal) => {
      signalA2 = signal;
      return doneA2.promise;
    });
    const callOtherRepo = settlement.execute(fixture.runOtherRepo, async (signal) => {
      signalOtherRepo = signal;
      return doneOtherRepo.promise;
    });

    const replayPromise = replay({ observation: released, releasedAt }, clock.now(), 5_000);

    // Only stale B in repo-a#42 is aborted; both A runs and repo-b#42 remain active.
    expect(signalB.aborted).toBe(true);
    expect(signalA1.aborted).toBe(false);
    expect(signalA2.aborted).toBe(false);
    expect(signalOtherRepo.aborted).toBe(false);

    // Verification and settlement wait until B's delayed callback drains.
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();

    doneB.resolve('late-b-response');
    expect(await callB).toEqual({ kind: 'discarded' });

    const firstResult = await replayPromise;
    expect(firstResult.selected).toEqual([fixture.runB]);
    expect(firstResult.pending).toEqual([]);
    expect(firstResult.results).toEqual([
      {
        kind: 'settled',
        reservations: [
          {
            reservationId: 'res-b-2',
            status: 'settled',
            settlementId: 'settlement-res-b-2',
            action: 'settled',
          },
        ],
      },
    ]);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith(fixture.runB);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledWith({
      tenantId: fixture.runB.tenantId,
      runId: fixture.runB.runId,
      headSha: fixture.runB.headSha,
      usageComplete: true,
    });
    expect(fixture.ledger.settledCount()).toBe(1);
    expect(fixture.ledger.hasSettled('res-b-2')).toBe(true);

    // Repeated replay of the same released observation returns cached result and does not settle twice.
    const repeatedResult = await replay(
      { observation: released, releasedAt },
      clock.set(releasedAt + 2_000),
      5_000,
    );
    expect(repeatedResult).toEqual(firstResult);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(fixture.ledger.settledCount()).toBe(1);

    // Release evidence past maxAgeMs is rejected without touching verify or settle.
    await expect(
      replay({ observation: released, releasedAt }, clock.set(releasedAt + 6_000), 5_000),
    ).rejects.toThrow(/fresh/i);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);

    // Non-superseded calls finish normally.
    doneA1.resolve('a1-ok');
    doneA2.resolve('a2-ok');
    doneOtherRepo.resolve('other-repo-ok');
    expect(await callA1).toEqual({ kind: 'accepted', value: 'a1-ok' });
    expect(await callA2).toEqual({ kind: 'accepted', value: 'a2-ok' });
    expect(await callOtherRepo).toEqual({ kind: 'accepted', value: 'other-repo-ok' });
  });

  it('tracks cancellation acknowledgements independently of ledger failure without enabling dispatch', async () => {
    const fixture = makeFixture();
    const clock = new ControlledClock(0);
    const backing = createMemoryRecoveryStore();
    const coordinator = new SynchronizeRecoveryCoordinator(backing.store);

    await coordinator.observe(fixture.obsA1, clock.now(), 1_000);
    await coordinator.observe(fixture.obsB2, clock.set(100), 1_000);
    const timerA3 = await coordinator.observe(fixture.obsA3, clock.set(200), 1_000);
    const releasedAt = clock.set(timerA3.deadline);
    const released = await coordinator.release(timerA3, releasedAt);
    if (!released) throw new Error('Expected release of head A');

    const acknowledgements: ModelCallRun[] = [];
    const verify = vi.fn(async (binding: ModelCallRun): Promise<SupersessionConfirmation> => {
      acknowledgements.push(binding);
      return { ...binding, outcome: 'cancelled', stale: true, usageComplete: true };
    });
    fixture.ledger.failNext = new Error('ledger temporarily unavailable');
    const settle = vi.fn((request: SupersededSettlementRequest) => fixture.ledger.settle(request));
    const settlement = createSupersessionSettlement({ verify, settle });
    const replay = createSynchronizeCancelReplay({ settlement, inventory: fixture.inventory });

    const doneB = deferred<string>();
    let signalB!: AbortSignal;
    const callB = settlement.execute(fixture.runB, async (signal) => {
      signalB = signal;
      await doneB.promise;
      throw new Error('aborted upstream call');
    });

    const replayPromise = replay({ observation: released, releasedAt }, clock.now(), 5_000);
    expect(signalB.aborted).toBe(true);
    doneB.resolve('late');
    expect(await callB).toEqual({ kind: 'discarded' });

    const result = await replayPromise;
    // Cancellation was acknowledged even though ledger settlement failed.
    expect(acknowledgements).toEqual([fixture.runB]);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(result.selected).toEqual([fixture.runB]);
    expect(result.results).toEqual([{ kind: 'pending' }]);
    expect(result.pending).toEqual([fixture.runB]);
    expect(fixture.ledger.settledCount()).toBe(0);

    // No dispatch occurred; only the recovery intent was recorded.
    expect(backing.intentsFor(primaryScope)).toHaveLength(1);
    expect(backing.intentsFor(otherRepoScope)).toHaveLength(0);

    // Once the ledger recovers, retry settles the reservation once and repeat replay stays idempotent.
    const retried = await settlement.retry(fixture.runB);
    expect(retried).toEqual({
      kind: 'settled',
      reservations: [
        {
          reservationId: 'res-b-2',
          status: 'settled',
          settlementId: 'settlement-res-b-2',
          action: 'settled',
        },
      ],
    });
    expect(fixture.ledger.settledCount()).toBe(1);
    expect(settle).toHaveBeenCalledTimes(2);

    const afterRecovery = await replay(
      { observation: released, releasedAt },
      clock.set(releasedAt + 100),
      5_000,
    );
    expect(afterRecovery.pending).toEqual([]);
    expect(afterRecovery.results).toEqual([retried]);
    expect(settle).toHaveBeenCalledTimes(2);
  });

  it('keeps B pending and skips settlement when cancellation or usage completeness is unconfirmed', async () => {
    const fixture = makeFixture();
    const release = { observation: fixture.obsA3, releasedAt: 1_200 };

    const incompleteUsageVerify = vi.fn(
      async (binding: ModelCallRun): Promise<SupersessionConfirmation> => ({
        ...binding,
        outcome: 'cancelled',
        stale: true,
        usageComplete: false,
      }),
    );
    const incompleteSettle = vi.fn((request: SupersededSettlementRequest) =>
      fixture.ledger.settle(request),
    );
    const incompleteSettlement = createSupersessionSettlement({
      verify: incompleteUsageVerify,
      settle: incompleteSettle,
    });
    const incompleteReplay = createSynchronizeCancelReplay({
      settlement: incompleteSettlement,
      inventory: fixture.inventory,
    });

    const incompleteResult = await incompleteReplay(release, 1_250, 500);
    expect(incompleteResult.selected).toEqual([fixture.runB]);
    expect(incompleteResult.pending).toEqual([fixture.runB]);
    expect(incompleteResult.results).toEqual([{ kind: 'pending' }]);
    expect(incompleteSettle).not.toHaveBeenCalled();

    const unknownVerify = vi.fn(
      async (binding: ModelCallRun): Promise<SupersessionConfirmation> => ({
        ...binding,
        outcome: 'unknown',
        stale: true,
        usageComplete: true,
      }),
    );
    const unknownSettle = vi.fn((request: SupersededSettlementRequest) =>
      fixture.ledger.settle(request),
    );
    const unknownSettlement = createSupersessionSettlement({
      verify: unknownVerify,
      settle: unknownSettle,
    });
    const unknownReplay = createSynchronizeCancelReplay({
      settlement: unknownSettlement,
      inventory: fixture.inventory,
    });

    const unknownResult = await unknownReplay(release, 1_250, 500);
    expect(unknownResult.selected).toEqual([fixture.runB]);
    expect(unknownResult.pending).toEqual([fixture.runB]);
    expect(unknownResult.results).toEqual([{ kind: 'pending' }]);
    expect(unknownSettle).not.toHaveBeenCalled();
  });

  it('selects both A occurrences once a later head C supersedes them without resettling B', async () => {
    const fixture = makeFixture();
    const obsC4: SynchronizeObservation = { ...primaryScope, order: 4, head: 'sha-c' };
    const verify = vi.fn(async (binding: ModelCallRun): Promise<SupersessionConfirmation> => ({
      ...binding,
      outcome: 'cancelled',
      stale: true,
      usageComplete: true,
    }));
    const settle = vi.fn((request: SupersededSettlementRequest) => fixture.ledger.settle(request));
    const settlement = createSupersessionSettlement({ verify, settle });
    const replay = createSynchronizeCancelReplay({ settlement, inventory: fixture.inventory });

    const onA3 = await replay({ observation: fixture.obsA3, releasedAt: 1_000 }, 1_050, 500);
    expect(onA3.selected).toEqual([fixture.runB]);
    expect(fixture.ledger.settledCount()).toBe(1);

    const onC4 = await replay({ observation: obsC4, releasedAt: 2_000 }, 2_050, 500);
    expect(onC4.selected).toEqual([fixture.runA1, fixture.runB, fixture.runA2]);
    expect(onC4.pending).toEqual([]);
    // Only runA1 and runA2 newly hit the ledger; runB reuses its settled receipt.
    expect(settle).toHaveBeenCalledTimes(3);
    expect(fixture.ledger.settledCount()).toBe(3);
    expect(fixture.ledger.hasSettled('res-a-1')).toBe(true);
    expect(fixture.ledger.hasSettled('res-b-2')).toBe(true);
    expect(fixture.ledger.hasSettled('res-a-2')).toBe(true);
    expect(fixture.ledger.hasSettled('res-other-repo')).toBe(false);
  });
});
