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

class TransactionalFake implements SynchronizeRecoveryStore {
  private readonly rows = new Map<string, Stored>();
  failNextCommit = false;
  pauseNext?: { started: () => void; wait: Promise<void> };
  pauseNextListStates?: { started: () => void; wait: Promise<void> };

  async transact<T>(
    scope: Scope,
    operation: (tx: SynchronizeRecoveryTransaction) => T,
  ): Promise<T> {
    if (this.pauseNext) {
      const pause = this.pauseNext;
      delete this.pauseNext;
      pause.started();
      await pause.wait;
    }
    const key = `${scope.tenant}/${scope.repository}/${scope.pullRequest}`;
    const before: Stored = this.rows.get(key) ?? { intents: new Map() };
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
    if (this.failNextCommit) {
      this.failNextCommit = false;
      throw new Error('commit failed');
    }
    this.rows.set(key, staged);
    return result;
  }

  async listStates(): Promise<SynchronizeState[]> {
    const snapshot = [...this.rows.values()].flatMap(({ state }) =>
      state ? [structuredClone(state)] : [],
    );
    if (this.pauseNextListStates) {
      const pause = this.pauseNextListStates;
      delete this.pauseNextListStates;
      pause.started();
      await pause.wait;
    }
    return snapshot;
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
  private readonly history = new Map<number, () => void>();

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
    this.callbacks.delete(handle as number);
  }

  async advanceTo(now: number): Promise<void> {
    this.now = now;
    const due = [...this.callbacks.entries()].filter(([, timer]) => timer.at <= now);
    for (const [id, timer] of due) {
      this.callbacks.delete(id);
      timer.callback();
    }
    await Promise.resolve();
    await Promise.resolve();
  }

  deliver(id: number): void {
    this.callbacks.delete(id);
    this.history.get(id)?.();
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
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('synchronize timer driver', () => {
  it('recovers remaining time across restart, keeps the default quiet period, and releases only the last burst head', async () => {
    const store = new TransactionalFake();
    const time = new FakeTime();
    const beforeRestart = new SynchronizeRecoveryCoordinator(store);
    await beforeRestart.observe(observation(1, 1, 'a'), 1_000);
    await beforeRestart.observe(observation(1, 2, 'b'), 30_000);

    time.now = 50_000;
    const afterRestart = new SynchronizeTimerDriver(
      new SynchronizeRecoveryCoordinator(store),
      time,
    );
    await afterRestart.recover();
    expect([...time.callbacks.values()].map(({ at }) => at)).toEqual([120_000]);
    await time.advanceTo(119_999);
    expect(store.intents(scope(1))).toEqual([]);
    await time.advanceTo(120_000);
    expect(store.intents(scope(1)).map(({ observation: value }) => value)).toEqual([
      observation(1, 2, 'b'),
    ]);
    await afterRestart.stop();
  });

  it('revalidates early callbacks and callbacks from an older timer after a newer observation', async () => {
    const store = new TransactionalFake();
    const time = new FakeTime();
    const driver = new SynchronizeTimerDriver(new SynchronizeRecoveryCoordinator(store), time);
    const old = await driver.observe(observation(1, 1, 'a'), 20);
    const oldId = [...time.callbacks.keys()][0]!;
    const latest = await driver.observe(observation(1, 2, 'b'), 10);
    const latestId = [...time.callbacks.keys()].at(-1)!;

    time.now = 10;
    time.deliver(oldId);
    await flush();
    expect(store.intents(scope(1))).toEqual([]);
    expect(old.deadline).toBe(20);
    expect(latest.deadline).toBe(10);
    time.now = 9;
    time.deliver(latestId);
    await flush();
    expect(store.intents(scope(1))).toEqual([]);
    expect([...time.callbacks.values()].some(({ at }) => at === 10)).toBe(true);
    await time.advanceTo(10);
    expect(store.intents(scope(1)).map(({ observation: value }) => value)).toEqual([
      observation(1, 2, 'b'),
    ]);
    await driver.stop();
  });

  it('releases an overdue recovered observation immediately', async () => {
    const store = new TransactionalFake();
    const beforeRestart = new SynchronizeRecoveryCoordinator(store);
    await beforeRestart.observe(observation(4, 1, 'overdue'), 10, 5);
    const time = new FakeTime();
    time.now = 99;
    const driver = new SynchronizeTimerDriver(new SynchronizeRecoveryCoordinator(store), time);
    await driver.recover();
    await time.advanceTo(99);
    expect(store.intents(scope(4)).map(({ observation: value }) => value)).toEqual([
      observation(4, 1, 'overdue'),
    ]);
    await driver.stop();
  });

  it('keeps a newer observation timer when recovery returns a stale snapshot', async () => {
    const store = new TransactionalFake();
    const time = new FakeTime();
    const driver = new SynchronizeTimerDriver(new SynchronizeRecoveryCoordinator(store), time);
    await driver.observe(observation(3, 1, 'a'), 100);

    let snapshotTaken!: () => void;
    let resumeRecovery!: () => void;
    const hasSnapshot = new Promise<void>((resolve) => {
      snapshotTaken = resolve;
    });
    const recoveryWait = new Promise<void>((resolve) => {
      resumeRecovery = resolve;
    });
    store.pauseNextListStates = { started: snapshotTaken, wait: recoveryWait };
    const recovering = driver.recover();
    await hasSnapshot;

    time.now = 50;
    const latest = await driver.observe(observation(3, 2, 'b'), 100);
    resumeRecovery();
    await recovering;

    expect([...time.callbacks.values()].map(({ at }) => at)).toEqual([latest.deadline]);
    await time.advanceTo(100);
    expect(store.intents(scope(3))).toEqual([]);
    await time.advanceTo(latest.deadline);
    expect(store.intents(scope(3)).map(({ observation: value }) => value)).toEqual([
      observation(3, 2, 'b'),
    ]);
    await driver.stop();
  });

  it('isolates PRs, ignores duplicate delivery and retries after transactional storage failure', async () => {
    const store = new TransactionalFake();
    const time = new FakeTime();
    const driver = new SynchronizeTimerDriver(new SynchronizeRecoveryCoordinator(store), time);
    await driver.observe(observation(1, 1, 'a'), 5);
    await driver.observe(observation(2, 1, 'x'), 5);
    const firstId = [...time.callbacks.keys()][0]!;
    store.failNextCommit = true;
    time.now = 5;
    time.deliver(firstId);
    await flush();
    expect(store.intents(scope(1))).toEqual([]);
    expect(store.intents(scope(2))).toEqual([]);

    await driver.recover();
    await time.advanceTo(5);
    expect(store.intents(scope(1)).map(({ observation: value }) => value)).toEqual([
      observation(1, 1, 'a'),
    ]);
    expect(store.intents(scope(2)).map(({ observation: value }) => value)).toEqual([
      observation(2, 1, 'x'),
    ]);
    await driver.stop();
  });

  it('clears pending timers and waits for active releases when stopped', async () => {
    const store = new TransactionalFake();
    const time = new FakeTime();
    const driver = new SynchronizeTimerDriver(new SynchronizeRecoveryCoordinator(store), time);
    await driver.observe(observation(1, 1, 'a'), 10);
    let started!: () => void;
    let resume!: () => void;
    const isStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      resume = resolve;
    });
    store.pauseNext = { started, wait };
    time.now = 10;
    time.deliver([...time.callbacks.keys()][0]!);
    await isStarted;
    let stopped = false;
    const stopping = driver.stop().then(() => {
      stopped = true;
    });
    await flush();
    expect(stopped).toBe(false);
    expect(time.callbacks.size).toBe(0);
    resume();
    await stopping;
    expect(time.callbacks.size).toBe(0);
  });
});
