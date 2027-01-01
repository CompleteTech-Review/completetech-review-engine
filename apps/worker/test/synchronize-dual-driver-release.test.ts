import { describe, expect, it } from 'vitest';
import {
  SynchronizeRecoveryCoordinator,
  type SynchronizeRecoveryScope,
  type SynchronizeRecoveryStore,
  type SynchronizeRecoveryTransaction,
  type SynchronizeRunIntent,
  type SynchronizeState,
} from '../src/synchronize-recovery.js';
import {
  SynchronizeTimerDriver,
  type SynchronizeTimerScheduler,
} from '../src/synchronize-timer-driver.js';

type Scope = SynchronizeRecoveryScope;

interface StoredScope {
  state?: SynchronizeState;
  intents: Map<string, SynchronizeRunIntent>;
}

interface TransactionBarrier {
  readonly entered: Promise<void>;
  release(): void;
}

interface TransactionEvent {
  scopeKey: string;
  phase: 'commit' | 'ack-lost' | 'rollback';
  stateOrder?: number;
  stateReleased?: boolean;
  intentKeys: string[];
}

function createGate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

function scopeKey(scope: Scope): string {
  return `${scope.tenant}/${scope.repository}/${scope.pullRequest}`;
}

/**
 * Shared synthetic transactional store that models:
 * - Per-scope serialization (independent PRs proceed without blocking each other)
 * - Atomic commit of state + intent rows
 * - Unique intent key enforcement (duplicate inserts fail the transaction)
 * - Deterministic transaction barriers and lost-acknowledgement faults
 */
class SharedTransactionalStore implements SynchronizeRecoveryStore {
  private readonly rows = new Map<string, StoredScope>();
  private readonly scopeLocks = new Map<string, Promise<void>>();
  private readonly pendingBarriers = new Map<
    string,
    Array<{ match: (op: string) => boolean; started: () => void; wait: Promise<void> }>
  >();
  private readonly ackLossScopes = new Set<string>();
  readonly events: TransactionEvent[] = [];
  readonly insertAttempts: string[] = [];

  installBarrier(
    scope: Scope,
    match: (operation: 'observe' | 'release') => boolean = () => true,
  ): TransactionBarrier {
    const key = scopeKey(scope);
    const enteredGate = createGate();
    const releaseGate = createGate();
    const queue = this.pendingBarriers.get(key) ?? [];
    queue.push({
      match: (op) => match(op as 'observe' | 'release'),
      started: enteredGate.open,
      wait: releaseGate.promise,
    });
    this.pendingBarriers.set(key, queue);
    return {
      entered: enteredGate.promise,
      release: releaseGate.open,
    };
  }

  loseNextAck(scope: Scope): void {
    this.ackLossScopes.add(scopeKey(scope));
  }

  async transact<T>(
    scope: Scope,
    operation: (tx: SynchronizeRecoveryTransaction) => T,
  ): Promise<T> {
    const key = scopeKey(scope);
    const previous = this.scopeLocks.get(key) ?? Promise.resolve();
    const releaseLock = createGate();
    const currentLock = previous.then(() => releaseLock.promise);
    this.scopeLocks.set(key, currentLock);

    await previous;
    try {
      const before: StoredScope = this.rows.get(key) ?? { intents: new Map() };
      const staged: StoredScope = {
        ...(before.state ? { state: structuredClone(before.state) } : {}),
        intents: new Map(
          [...before.intents.entries()].map(([intentKey, value]) => [
            intentKey,
            structuredClone(value),
          ]),
        ),
      };

      let kind: 'observe' | 'release' = 'observe';
      const result = operation({
        getState: () => staged.state && structuredClone(staged.state),
        putState: (state) => {
          staged.state = structuredClone(state);
        },
        insertIntent: (intent) => {
          kind = 'release';
          this.insertAttempts.push(intent.key);
          if (staged.intents.has(intent.key)) {
            throw new Error(`Duplicate intent key: ${intent.key}`);
          }
          staged.intents.set(intent.key, structuredClone(intent));
        },
      });

      const barriers = this.pendingBarriers.get(key);
      if (barriers && barriers.length > 0) {
        const index = barriers.findIndex((entry) => entry.match(kind));
        if (index !== -1) {
          const [barrier] = barriers.splice(index, 1);
          barrier!.started();
          await barrier!.wait;
        }
      }

      this.rows.set(key, staged);
      const intentKeys = [...staged.intents.keys()];
      if (this.ackLossScopes.delete(key)) {
        this.events.push({
          scopeKey: key,
          phase: 'ack-lost',
          ...(staged.state
            ? { stateOrder: staged.state.observation.order, stateReleased: staged.state.released }
            : {}),
          intentKeys,
        });
        throw new Error('commit acknowledgement lost');
      }

      this.events.push({
        scopeKey: key,
        phase: 'commit',
        ...(staged.state
          ? { stateOrder: staged.state.observation.order, stateReleased: staged.state.released }
          : {}),
        intentKeys,
      });
      return result;
    } catch (error) {
      if (!(error instanceof Error && error.message === 'commit acknowledgement lost')) {
        const current = this.rows.get(key);
        this.events.push({
          scopeKey: key,
          phase: 'rollback',
          ...(current?.state
            ? { stateOrder: current.state.observation.order, stateReleased: current.state.released }
            : {}),
          intentKeys: [...(current?.intents.keys() ?? [])],
        });
      }
      throw error;
    } finally {
      releaseLock.open();
      if (this.scopeLocks.get(key) === currentLock) {
        this.scopeLocks.delete(key);
      }
    }
  }

  async listStates(): Promise<SynchronizeState[]> {
    return [...this.rows.values()].flatMap(({ state }) => (state ? [structuredClone(state)] : []));
  }

  getState(scope: Scope): SynchronizeState | undefined {
    const state = this.rows.get(scopeKey(scope))?.state;
    return state ? structuredClone(state) : undefined;
  }

  intents(scope: Scope): SynchronizeRunIntent[] {
    return [...(this.rows.get(scopeKey(scope))?.intents.values() ?? [])].map((intent) =>
      structuredClone(intent),
    );
  }

  eventsFor(scope: Scope): TransactionEvent[] {
    const key = scopeKey(scope);
    return this.events.filter((event) => event.scopeKey === key);
  }
}

class FakeScheduler implements SynchronizeTimerScheduler {
  now = 0;
  private nextId = 0;
  readonly callbacks = new Map<number, { at: number; callback: () => void }>();

  nowMs(): number {
    return this.now;
  }

  set(callback: () => void, delayMs: number): number {
    const id = ++this.nextId;
    this.callbacks.set(id, { at: this.now + delayMs, callback });
    return id;
  }

  clear(handle: unknown): void {
    this.callbacks.delete(handle as number);
  }

  deliverDueAt(now: number): number {
    this.now = now;
    const due = [...this.callbacks.entries()].filter(([, timer]) => timer.at <= now);
    for (const [id, timer] of due) {
      this.callbacks.delete(id);
      timer.callback();
    }
    return due.length;
  }

  scheduledTimes(): number[] {
    return [...this.callbacks.values()].map(({ at }) => at).sort((a, b) => a - b);
  }
}

const scope = (pullRequest: number): Scope => ({
  tenant: 'tenant-a',
  repository: 'repo-1',
  pullRequest,
});

const obs = (pullRequest: number, order: number, head: string) => ({
  ...scope(pullRequest),
  order,
  head,
});

const flush = async (ticks = 4): Promise<void> => {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
};

describe('synchronize dual-driver release', () => {
  const NONDEFAULT_QUIET_MS = 30_000;
  const OTHER_PR_QUIET_MS = 12_000;

  it('recovers independent PRs with nondefault quiet periods and commits one intent when both drivers deliver the same due timer', async () => {
    const store = new SharedTransactionalStore();
    const seed = new SynchronizeRecoveryCoordinator(store);
    await seed.observe(obs(1, 1, 'sha-1a'), 1_000, NONDEFAULT_QUIET_MS);
    await seed.observe(obs(1, 2, 'sha-1b'), 10_000, NONDEFAULT_QUIET_MS);
    await seed.observe(obs(2, 1, 'sha-2a'), 5_000, OTHER_PR_QUIET_MS);

    const schedulerA = new FakeScheduler();
    const schedulerB = new FakeScheduler();
    schedulerA.now = 15_000;
    schedulerB.now = 15_000;

    const driverA = new SynchronizeTimerDriver(
      new SynchronizeRecoveryCoordinator(store),
      schedulerA,
    );
    const driverB = new SynchronizeTimerDriver(
      new SynchronizeRecoveryCoordinator(store),
      schedulerB,
    );

    await driverA.recover();
    await driverB.recover();

    expect(schedulerA.scheduledTimes()).toEqual([17_000, 40_000]);
    expect(schedulerB.scheduledTimes()).toEqual([17_000, 40_000]);

    // Hold PR 1's release inside driver A while PR 2 finishes independently on both drivers.
    const pr1Barrier = store.installBarrier(scope(1), (op) => op === 'release');
    expect(schedulerA.deliverDueAt(40_000)).toBe(2);
    await pr1Barrier.entered;

    // Before PR 1's barrier releases, PR 1 has no committed intent yet.
    expect(store.intents(scope(1))).toEqual([]);

    // PR 2 is unaffected by PR 1's held barrier.
    expect(schedulerB.deliverDueAt(17_000)).toBe(1);
    await flush();
    expect(store.intents(scope(2)).map(({ observation }) => observation)).toEqual([
      obs(2, 1, 'sha-2a'),
    ]);

    // Now deliver PR 1's due timer on driver B too; it must serialize behind driver A.
    expect(schedulerB.deliverDueAt(40_000)).toBe(1);
    await flush();
    expect(store.intents(scope(1))).toEqual([]);

    // Release PR 1 barrier: driver A commits, then driver B observes released=true and inserts nothing.
    pr1Barrier.release();
    await flush();

    expect(store.intents(scope(1)).map(({ observation }) => observation)).toEqual([
      obs(1, 2, 'sha-1b'),
    ]);
    expect(store.intents(scope(2)).map(({ observation }) => observation)).toEqual([
      obs(2, 1, 'sha-2a'),
    ]);
    expect(store.insertAttempts).toHaveLength(2);
    expect(store.eventsFor(scope(1)).map((event) => event.intentKeys.length)).toEqual([0, 0, 1, 1]);

    await driverA.stop();
    await driverB.stop();
  });

  it('races an older callback against a newer push when the older release commits first', async () => {
    const store = new SharedTransactionalStore();
    const seed = new SynchronizeRecoveryCoordinator(store);
    await seed.observe(obs(1, 1, 'sha-old'), 5_000, NONDEFAULT_QUIET_MS);

    const schedulerA = new FakeScheduler();
    const schedulerB = new FakeScheduler();
    schedulerA.now = 10_000;
    schedulerB.now = 10_000;

    const driverA = new SynchronizeTimerDriver(
      new SynchronizeRecoveryCoordinator(store),
      schedulerA,
    );
    const driverB = new SynchronizeTimerDriver(
      new SynchronizeRecoveryCoordinator(store),
      schedulerB,
    );

    await driverA.recover();
    await driverB.recover();
    expect(schedulerA.scheduledTimes()).toEqual([35_000]);
    expect(schedulerB.scheduledTimes()).toEqual([35_000]);

    // Hold driver A's release transaction for order 1 right before commit.
    const releaseBarrier = store.installBarrier(scope(1), (op) => op === 'release');
    expect(schedulerA.deliverDueAt(35_000)).toBe(1);
    await releaseBarrier.entered;

    // Driver B submits a newer push while driver A's release holds the scope lock.
    schedulerB.now = 35_000;
    const observePromise = driverB.observe(obs(1, 2, 'sha-new'), NONDEFAULT_QUIET_MS);
    await flush();

    // At this boundary neither transaction has committed.
    expect(store.intents(scope(1))).toEqual([]);
    expect(store.getState(scope(1))?.observation).toEqual(obs(1, 1, 'sha-old'));

    // Release the barrier: order 1 release commits first, then order 2 observe commits next.
    releaseBarrier.release();
    const observedState = await observePromise;
    await flush();

    expect(observedState).toEqual({
      observation: obs(1, 2, 'sha-new'),
      deadline: 65_000,
      released: false,
    });
    expect(store.intents(scope(1)).map(({ observation }) => observation)).toEqual([
      obs(1, 1, 'sha-old'),
    ]);

    // Before the newer push's quiet period expires, no second intent is permitted.
    schedulerB.deliverDueAt(64_999);
    await flush();
    expect(store.intents(scope(1)).map(({ observation }) => observation)).toEqual([
      obs(1, 1, 'sha-old'),
    ]);

    // Once the newer push's deadline arrives, driver B commits the second intent.
    expect(schedulerB.deliverDueAt(65_000)).toBe(1);
    await flush();
    expect(store.intents(scope(1)).map(({ observation }) => observation)).toEqual([
      obs(1, 1, 'sha-old'),
      obs(1, 2, 'sha-new'),
    ]);

    // Replaying driver B's older timer cannot create another intent.
    expect(schedulerB.scheduledTimes()).toEqual([]);

    const pr1Events = store.eventsFor(scope(1));
    expect(
      pr1Events.map((e) => ({
        phase: e.phase,
        order: e.stateOrder,
        released: e.stateReleased,
        intents: e.intentKeys.length,
      })),
    ).toEqual([
      { phase: 'commit', order: 1, released: false, intents: 0 },
      { phase: 'commit', order: 1, released: true, intents: 1 },
      { phase: 'commit', order: 2, released: false, intents: 1 },
      { phase: 'commit', order: 2, released: true, intents: 2 },
    ]);

    await driverA.stop();
    await driverB.stop();
  });

  it('races an older callback against a newer push when the newer push commits first', async () => {
    const store = new SharedTransactionalStore();
    const seed = new SynchronizeRecoveryCoordinator(store);
    await seed.observe(obs(1, 1, 'sha-old'), 5_000, NONDEFAULT_QUIET_MS);

    const schedulerA = new FakeScheduler();
    const schedulerB = new FakeScheduler();
    schedulerA.now = 10_000;
    schedulerB.now = 10_000;

    const driverA = new SynchronizeTimerDriver(
      new SynchronizeRecoveryCoordinator(store),
      schedulerA,
    );
    const driverB = new SynchronizeTimerDriver(
      new SynchronizeRecoveryCoordinator(store),
      schedulerB,
    );

    await driverA.recover();
    await driverB.recover();

    // Hold driver B's observe(order 2) right before commit.
    const observeBarrier = store.installBarrier(scope(1), (op) => op === 'observe');
    schedulerB.now = 35_000;
    const observePromise = driverB.observe(obs(1, 2, 'sha-new'), NONDEFAULT_QUIET_MS);
    await observeBarrier.entered;

    // Driver A's due callback for order 1 arrives and waits behind driver B's transaction.
    expect(schedulerA.deliverDueAt(35_000)).toBe(1);
    await flush();

    expect(store.intents(scope(1))).toEqual([]);

    // Release the barrier: order 2 commits first, so order 1's callback is superseded and creates no intent.
    observeBarrier.release();
    const observedState = await observePromise;
    await flush();

    expect(observedState).toEqual({
      observation: obs(1, 2, 'sha-new'),
      deadline: 65_000,
      released: false,
    });
    expect(store.intents(scope(1))).toEqual([]);
    expect(store.getState(scope(1))?.released).toBe(false);

    // At 35_000..64_999 still no intent is permitted.
    schedulerB.deliverDueAt(64_999);
    await flush();
    expect(store.intents(scope(1))).toEqual([]);

    // At 65_000 only order 2's intent is created.
    expect(schedulerB.deliverDueAt(65_000)).toBe(1);
    await flush();
    expect(store.intents(scope(1)).map(({ observation }) => observation)).toEqual([
      obs(1, 2, 'sha-new'),
    ]);
    expect(store.insertAttempts).toHaveLength(1);

    const pr1Events = store.eventsFor(scope(1));
    expect(
      pr1Events.map((e) => ({
        phase: e.phase,
        order: e.stateOrder,
        released: e.stateReleased,
        intents: e.intentKeys.length,
      })),
    ).toEqual([
      { phase: 'commit', order: 1, released: false, intents: 0 },
      { phase: 'commit', order: 2, released: false, intents: 0 },
      { phase: 'commit', order: 2, released: false, intents: 0 },
      { phase: 'commit', order: 2, released: true, intents: 1 },
    ]);

    await driverA.stop();
    await driverB.stop();
  });

  it('prevents duplicate intents when a release commits with a lost acknowledgement and both drivers restart', async () => {
    const store = new SharedTransactionalStore();
    const seed = new SynchronizeRecoveryCoordinator(store);
    const pr1Pending = await seed.observe(obs(1, 1, 'sha-1'), 0, NONDEFAULT_QUIET_MS);
    await seed.observe(obs(2, 1, 'sha-2'), 0, OTHER_PR_QUIET_MS);

    const schedulerA = new FakeScheduler();
    const schedulerB = new FakeScheduler();
    const driverA = new SynchronizeTimerDriver(
      new SynchronizeRecoveryCoordinator(store),
      schedulerA,
    );
    const driverB = new SynchronizeTimerDriver(
      new SynchronizeRecoveryCoordinator(store),
      schedulerB,
    );

    await driverA.recover();
    await driverB.recover();
    expect(schedulerA.scheduledTimes()).toEqual([OTHER_PR_QUIET_MS, NONDEFAULT_QUIET_MS]);
    expect(schedulerB.scheduledTimes()).toEqual([OTHER_PR_QUIET_MS, NONDEFAULT_QUIET_MS]);

    // Simulate a committed release for PR 1 whose acknowledgement is lost.
    store.loseNextAck(scope(1));
    expect(schedulerA.deliverDueAt(NONDEFAULT_QUIET_MS)).toBe(2);
    await flush();

    // State and intent are committed even though the caller saw an error.
    expect(store.getState(scope(1))?.released).toBe(true);
    expect(store.intents(scope(1)).map(({ observation }) => observation)).toEqual([
      obs(1, 1, 'sha-1'),
    ]);

    await driverA.stop();
    await driverB.stop();

    // Restart both drivers with fresh coordinators and schedulers.
    const restartedSchedulerA = new FakeScheduler();
    const restartedSchedulerB = new FakeScheduler();
    restartedSchedulerA.now = NONDEFAULT_QUIET_MS;
    restartedSchedulerB.now = NONDEFAULT_QUIET_MS;
    const restartedCoordinatorA = new SynchronizeRecoveryCoordinator(store);
    const restartedCoordinatorB = new SynchronizeRecoveryCoordinator(store);
    const restartedA = new SynchronizeTimerDriver(restartedCoordinatorA, restartedSchedulerA);
    const restartedB = new SynchronizeTimerDriver(restartedCoordinatorB, restartedSchedulerB);

    const recoveredA = await restartedA.recover();
    const recoveredB = await restartedB.recover();

    // PR 1 is already released so neither restarted driver reschedules it.
    expect(recoveredA.map((s) => s.observation.pullRequest)).toEqual([]);
    expect(recoveredB.map((s) => s.observation.pullRequest)).toEqual([]);
    expect(restartedSchedulerA.scheduledTimes()).toEqual([]);
    expect(restartedSchedulerB.scheduledTimes()).toEqual([]);

    // Even if both restarted coordinators retry releasing the captured pre-restart PR 1 timer,
    // no duplicate intent appears and no duplicate insert is attempted.
    const [retryA, retryB] = await Promise.all([
      restartedCoordinatorA.release(pr1Pending, NONDEFAULT_QUIET_MS),
      restartedCoordinatorB.release(pr1Pending, NONDEFAULT_QUIET_MS),
    ]);
    expect(retryA).toBeUndefined();
    expect(retryB).toBeUndefined();

    expect(store.intents(scope(1)).map(({ observation }) => observation)).toEqual([
      obs(1, 1, 'sha-1'),
    ]);
    expect(store.intents(scope(2)).map(({ observation }) => observation)).toEqual([
      obs(2, 1, 'sha-2'),
    ]);
    expect(store.insertAttempts).toHaveLength(2);
    expect(store.eventsFor(scope(1)).some((event) => event.phase === 'ack-lost')).toBe(true);

    await restartedA.stop();
    await restartedB.stop();
  });
});
