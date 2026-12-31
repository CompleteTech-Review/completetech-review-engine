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
type Stored = { state?: SynchronizeState; intents: Map<string, SynchronizeRunIntent> };
type Gate = { started: () => void; wait: Promise<void> };

class DeferredStore implements SynchronizeRecoveryStore {
  private readonly rows = new Map<string, Stored>();
  readonly transactionGates: Gate[] = [];
  readonly listGates: Gate[] = [];

  async transact<T>(
    scope: Scope,
    operation: (tx: SynchronizeRecoveryTransaction) => T,
  ): Promise<T> {
    const gate = this.transactionGates.shift();
    if (gate) {
      gate.started();
      await gate.wait;
    }
    const key = `${scope.tenant}/${scope.repository}/${scope.pullRequest}`;
    const before = this.rows.get(key) ?? { intents: new Map<string, SynchronizeRunIntent>() };
    const staged: Stored = {
      ...(before.state ? { state: before.state } : {}),
      intents: new Map(before.intents),
    };
    const result = operation({
      getState: () => staged.state && structuredClone(staged.state),
      putState: (state) => {
        staged.state = structuredClone(state);
      },
      insertIntent: (intent) => {
        staged.intents.set(intent.key, structuredClone(intent));
      },
    });
    this.rows.set(key, staged);
    return result;
  }

  async listStates(): Promise<SynchronizeState[]> {
    const gate = this.listGates.shift();
    if (gate) {
      gate.started();
      await gate.wait;
    }
    return [...this.rows.values()].flatMap(({ state }) => (state ? [structuredClone(state)] : []));
  }

  intents(scope: Scope): SynchronizeRunIntent[] {
    return [
      ...(this.rows
        .get(`${scope.tenant}/${scope.repository}/${scope.pullRequest}`)
        ?.intents.values() ?? []),
    ];
  }
}

class FakeTime implements SynchronizeTimerScheduler {
  now = 0;
  private nextId = 0;
  readonly callbacks = new Map<number, { at: number; callback: () => void }>();
  readonly history = new Map<number, () => void>();
  readonly cleared: number[] = [];

  nowMs(): number {
    return this.now;
  }
  set(callback: () => void, delayMs: number): number {
    const id = ++this.nextId;
    this.callbacks.set(id, { at: this.now + delayMs, callback });
    this.history.set(id, callback);
    return id;
  }
  clear(handle: unknown): void {
    this.cleared.push(handle as number);
    this.callbacks.delete(handle as number);
  }
  deliver(id: number): void {
    this.callbacks.delete(id);
    this.history.get(id)?.();
  }
  async advanceTo(now: number): Promise<void> {
    this.now = now;
    for (const [id, timer] of [...this.callbacks]) {
      if (timer.at <= now) this.deliver(id);
    }
    await Promise.resolve();
    await Promise.resolve();
  }
}

const scope = (pullRequest: number): Scope => ({
  tenant: 'tenant',
  repository: 'repo',
  pullRequest,
});
const observation = (pullRequest: number, order: number, head: string) => ({
  ...scope(pullRequest),
  order,
  head,
});
const deferred = () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe('synchronize stop drain', () => {
  it('shares shutdown completion across callers until every active release settles, including rejection', async () => {
    const store = new DeferredStore();
    const time = new FakeTime();
    const driver = new SynchronizeTimerDriver(new SynchronizeRecoveryCoordinator(store), time);
    await driver.observe(observation(1, 1, 'one'), 10);
    await driver.observe(observation(2, 1, 'two'), 10);

    const first = deferred();
    const second = deferred();
    const firstStarted = deferred();
    const secondStarted = deferred();
    store.transactionGates.push(
      { started: firstStarted.resolve, wait: first.promise },
      { started: secondStarted.resolve, wait: second.promise },
    );
    time.now = 10;
    const timerIds = [...time.callbacks.keys()];
    time.deliver(timerIds[0]!);
    time.deliver(timerIds[1]!);
    await Promise.all([firstStarted.promise, secondStarted.promise]);

    let firstStopped = false;
    let secondStopped = false;
    const stoppingA = driver.stop().then(() => {
      firstStopped = true;
    });
    const stoppingB = driver.stop().then(() => {
      secondStopped = true;
    });
    expect(time.cleared).toEqual([]);
    first.resolve();
    await flush();
    expect(firstStopped).toBe(false);
    expect(secondStopped).toBe(false);
    second.reject(new Error('release failed'));
    await Promise.all([stoppingA, stoppingB]);
    expect(firstStopped).toBe(true);
    expect(secondStopped).toBe(true);
    expect(time.callbacks.size).toBe(0);
  });

  it('clears each outstanding handle once and prevents early wakeups from rescheduling after stop', async () => {
    const store = new DeferredStore();
    const time = new FakeTime();
    const driver = new SynchronizeTimerDriver(new SynchronizeRecoveryCoordinator(store), time);
    await driver.observe(observation(3, 1, 'early'), 10);
    const originalId = [...time.callbacks.keys()][0]!;
    time.now = 4;
    time.deliver(originalId);
    await flush();
    const replacementId = [...time.callbacks.keys()][0]!;
    expect(time.callbacks.get(replacementId)?.at).toBe(10);

    await driver.stop();
    expect(time.cleared).toEqual([replacementId]);
    time.deliver(originalId);
    time.deliver(replacementId);
    await flush();
    expect(time.callbacks.size).toBe(0);
    expect(store.intents(scope(3))).toEqual([]);
  });

  it('does not schedule an observation that resolves after shutdown begins', async () => {
    const store = new DeferredStore();
    const time = new FakeTime();
    const driver = new SynchronizeTimerDriver(new SynchronizeRecoveryCoordinator(store), time);
    const gate = deferred();
    const started = deferred();
    store.transactionGates.push({ started: started.resolve, wait: gate.promise });
    const observing = driver.observe(observation(4, 1, 'late'), 90_000);
    await started.promise;
    const stopping = driver.stop();
    gate.resolve();
    await Promise.all([observing, stopping]);
    expect(time.callbacks.size).toBe(0);
  });

  it('lets a replacement driver recover the pending deadline without duplicate release', async () => {
    const store = new DeferredStore();
    const firstTime = new FakeTime();
    const first = new SynchronizeTimerDriver(new SynchronizeRecoveryCoordinator(store), firstTime);
    const pending = await first.observe(observation(5, 1, 'recover'), 90_000);
    const staleTimer = [...firstTime.callbacks.keys()][0]!;
    await first.stop();

    const replacementTime = new FakeTime();
    replacementTime.now = 20_000;
    const replacement = new SynchronizeTimerDriver(
      new SynchronizeRecoveryCoordinator(store),
      replacementTime,
    );
    await replacement.recover();
    expect([...replacementTime.callbacks.values()].map(({ at }) => at)).toEqual([pending.deadline]);
    firstTime.deliver(staleTimer);
    await replacementTime.advanceTo(pending.deadline);
    expect(store.intents(scope(5)).map(({ observation: value }) => value)).toEqual([
      observation(5, 1, 'recover'),
    ]);
    await replacement.stop();
  });
});
