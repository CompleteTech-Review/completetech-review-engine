import { describe, expect, it } from 'vitest';
import {
  SynchronizeRecoveryCoordinator,
  type SynchronizeRecoveryScope,
  type SynchronizeRecoveryStore,
  type SynchronizeRunIntent,
  type SynchronizeState,
} from '../src/synchronize-recovery.js';

type Scope = SynchronizeRecoveryScope;
type Stored = { state?: SynchronizeState; intents: Map<string, SynchronizeRunIntent> };

class TransactionalFake implements SynchronizeRecoveryStore {
  private readonly rows = new Map<string, Stored>();
  failNextCommit = false;
  loseNextAcknowledgement = false;

  async transact<T>(
    scope: Scope,
    operation: (tx: {
      getState(): SynchronizeState | undefined;
      putState(state: SynchronizeState): void;
      insertIntent(intent: SynchronizeRunIntent): void;
    }) => T,
  ): Promise<T> {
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
    if (this.loseNextAcknowledgement) {
      this.loseNextAcknowledgement = false;
      throw new Error('acknowledgement lost');
    }
    return result;
  }

  async listStates(): Promise<SynchronizeState[]> {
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

describe('synchronize recovery coordinator', () => {
  it('keeps state absent until a synchronize observation is stored', async () => {
    const store = new TransactionalFake();
    await store.transact(scope(1), () => undefined);
    expect(await store.listStates()).toEqual([]);
  });

  it('recovers the original pending deadline and preserves released watermarks', async () => {
    const store = new TransactionalFake();
    const first = new SynchronizeRecoveryCoordinator(store);
    await first.observe(observation(1, 1, 'a'), 100, 20);
    const second = new SynchronizeRecoveryCoordinator(store);
    const rescheduled: SynchronizeState[] = [];
    expect(
      await second.recover((timer) => {
        rescheduled.push(timer);
      }),
    ).toEqual([{ observation: observation(1, 1, 'a'), deadline: 120, released: false }]);
    expect(rescheduled[0]?.deadline).toBe(120);
    await second.release(rescheduled[0]!, 120);
    const third = new SynchronizeRecoveryCoordinator(store);
    expect(await third.recover(() => {})).toEqual([]);
    await third.observe(observation(1, 1, 'a'), 200, 999);
    expect(store.intents(scope(1))).toHaveLength(1);
  });

  it('commits release and intent atomically, and safely retries a lost acknowledgement', async () => {
    const store = new TransactionalFake();
    const coordinator = new SynchronizeRecoveryCoordinator(store);
    const timer = await coordinator.observe(observation(1, 1, 'a'), 10, 5);
    store.failNextCommit = true;
    await expect(coordinator.release(timer, 15)).rejects.toThrow('commit failed');
    expect(store.intents(scope(1))).toHaveLength(0);
    const pending: SynchronizeState[] = [];
    await coordinator.recover((state) => {
      pending.push(state);
    });
    expect(pending[0]?.released).toBe(false);

    store.loseNextAcknowledgement = true;
    await expect(coordinator.release(timer, 15)).rejects.toThrow('acknowledgement lost');
    expect(store.intents(scope(1))).toHaveLength(1);
    await coordinator.release(timer, 15);
    expect(store.intents(scope(1))).toHaveLength(1);
    expect(await coordinator.recover(() => {})).toEqual([]);
  });

  it('ignores duplicate and stale timers, coalesces to the latest head, and isolates PRs', async () => {
    const store = new TransactionalFake();
    const coordinator = new SynchronizeRecoveryCoordinator(store);
    const oldTimer = await coordinator.observe(observation(1, 1, 'a'), 0, 10);
    const latestTimer = await coordinator.observe(observation(1, 2, 'b'), 5, 10);
    const otherPrTimer = await coordinator.observe(observation(2, 1, 'x'), 5, 10);
    expect(await coordinator.release(oldTimer, 15)).toBeUndefined();
    expect(await coordinator.release(latestTimer, 15)).toEqual(observation(1, 2, 'b'));
    expect(await coordinator.release(latestTimer, 15)).toBeUndefined();
    expect(await coordinator.release(otherPrTimer, 15)).toEqual(observation(2, 1, 'x'));
    expect(store.intents(scope(1)).map(({ observation: o }) => o)).toEqual([
      observation(1, 2, 'b'),
    ]);
    expect(store.intents(scope(2)).map(({ observation: o }) => o)).toEqual([
      observation(2, 1, 'x'),
    ]);
  });

  it('keeps a saved deadline through config changes and applies new quiet periods to newer pushes', async () => {
    const store = new TransactionalFake();
    const beforeRestart = new SynchronizeRecoveryCoordinator(store);
    const timer = await beforeRestart.observe(observation(1, 1, 'a'), 100, 50);
    const afterRestart = new SynchronizeRecoveryCoordinator(store);
    const rescheduled: SynchronizeState[] = [];
    await afterRestart.recover((state) => {
      rescheduled.push(state);
    });
    const recovered = rescheduled[0]!;
    expect(recovered.deadline).toBe(150);
    expect(await afterRestart.observe(observation(1, 1, 'a'), 120, 1)).toEqual(timer);
    const newer = await afterRestart.observe(observation(1, 2, 'b'), 120, 7);
    expect(newer.deadline).toBe(127);
    expect(await afterRestart.release(recovered, 150)).toBeUndefined();
    expect(await afterRestart.release(newer, 127)).toEqual(observation(1, 2, 'b'));
  });
});
