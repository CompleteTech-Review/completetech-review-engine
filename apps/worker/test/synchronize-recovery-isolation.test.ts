import { describe, expect, it } from 'vitest';
import {
  SynchronizeRecoveryCoordinator,
  type SynchronizeRecoveryScope,
  type SynchronizeRecoveryStore,
  type SynchronizeRecoveryTransaction,
  type SynchronizeRunIntent,
  type SynchronizeState,
} from '../src/synchronize-recovery.js';

type Scope = SynchronizeRecoveryScope;
type Stored = { state?: SynchronizeState; intents: Map<string, SynchronizeRunIntent> };

class MutableListFake implements SynchronizeRecoveryStore {
  private readonly rows = new Map<string, Stored>();

  private keyOf(scope: Scope): string {
    return `${scope.tenant}/${scope.repository}/${scope.pullRequest}`;
  }

  async transact<T>(
    scope: Scope,
    operation: (tx: SynchronizeRecoveryTransaction) => T,
  ): Promise<T> {
    const key = this.keyOf(scope);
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
    this.rows.set(key, staged);
    return result;
  }

  /** Intentionally returns live row references to verify coordinator snapshot isolation. */
  async listStates(): Promise<SynchronizeState[]> {
    return [...this.rows.values()].flatMap(({ state }) => (state ? [state] : []));
  }

  rawState(scope: Scope): SynchronizeState | undefined {
    return this.rows.get(this.keyOf(scope))?.state;
  }

  intents(scope: Scope): SynchronizeRunIntent[] {
    return [...(this.rows.get(this.keyOf(scope))?.intents.values() ?? [])];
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

describe('synchronize recovery isolation', () => {
  it('continues past a rejected first callback, surfaces the failure after the pass, and leaves stored state untouched', async () => {
    const store = new MutableListFake();
    const coordinator = new SynchronizeRecoveryCoordinator(store);
    const first = await coordinator.observe(observation(1, 1, 'head-1'), 100, 90_000);
    const second = await coordinator.observe(observation(2, 1, 'head-2'), 110, 90_000);

    const attempted: number[] = [];
    const seen: SynchronizeState[] = [];
    const failure = new Error('first timer registration failed');

    await expect(
      coordinator.recover(async (timer) => {
        attempted.push(timer.observation.pullRequest);
        seen.push(structuredClone(timer));
        if (timer.observation.pullRequest === 1) {
          throw failure;
        }
      }),
    ).rejects.toBe(failure);

    expect(attempted).toEqual([1, 2]);
    expect(seen).toEqual([first, second]);
    expect(store.rawState(scope(1))).toEqual(first);
    expect(store.rawState(scope(2))).toEqual(second);
    expect(store.intents(scope(1))).toEqual([]);
    expect(store.intents(scope(2))).toEqual([]);
  });

  it('collects multiple callback failures into an AggregateError after attempting all pending PRs in order', async () => {
    const store = new MutableListFake();
    const coordinator = new SynchronizeRecoveryCoordinator(store);
    await coordinator.observe(observation(1, 1, 'a'), 10, 50);
    await coordinator.observe(observation(2, 1, 'b'), 20, 50);
    await coordinator.observe(observation(3, 1, 'c'), 30, 50);

    const attempted: number[] = [];
    const err1 = new Error('pr 1 failed');
    const err3 = new Error('pr 3 failed');

    let caught: unknown;
    try {
      await coordinator.recover((timer) => {
        attempted.push(timer.observation.pullRequest);
        if (timer.observation.pullRequest === 1) return Promise.reject(err1);
        if (timer.observation.pullRequest === 3) throw err3;
      });
    } catch (error) {
      caught = error;
    }

    expect(attempted).toEqual([1, 2, 3]);
    expect(caught).toBeInstanceOf(AggregateError);
    expect((caught as AggregateError).errors).toEqual([err1, err3]);
  });

  it('captures pending timer values before awaiting reschedule and isolates callbacks from store-owned row mutations', async () => {
    const store = new MutableListFake();
    const coordinator = new SynchronizeRecoveryCoordinator(store);
    const first = await coordinator.observe(observation(1, 1, 'first-head'), 100, 90_000);
    const second = await coordinator.observe(observation(2, 1, 'second-head'), 200, 90_000);

    const received: SynchronizeState[] = [];
    const returned = await coordinator.recover(async (timer) => {
      received.push(structuredClone(timer));
      if (timer.observation.pullRequest === 1) {
        const liveSecond = store.rawState(scope(2))!;
        liveSecond.observation.head = 'mutated-in-store';
        liveSecond.deadline = 999_999;
        liveSecond.released = true;
      }
      timer.observation.head = 'mutated-by-callback';
      timer.deadline = 0;
    });

    expect(received).toEqual([first, second]);
    expect(returned).toEqual([first, second]);
    expect(returned[0]).not.toBe(first);
    expect(returned[1]).not.toBe(second);
  });

  it('records exactly one intent for the latest eligible head across a failed recovery, second recovery, and duplicate timer firings', async () => {
    const store = new MutableListFake();
    const beforeRestart = new SynchronizeRecoveryCoordinator(store);
    const stalePr1 = await beforeRestart.observe(observation(1, 1, 'pr1-stale'), 100, 90_000);
    const latestPr1 = await beforeRestart.observe(observation(1, 2, 'pr1-latest'), 110, 90_000);
    const pr2 = await beforeRestart.observe(observation(2, 1, 'pr2-head'), 120, 90_000);

    const afterRestart = new SynchronizeRecoveryCoordinator(store);
    const firstPass: SynchronizeState[] = [];
    await expect(
      afterRestart.recover(async (timer) => {
        firstPass.push(structuredClone(timer));
        if (timer.observation.pullRequest === 1) {
          throw new Error('transient registration error');
        }
      }),
    ).rejects.toThrow('transient registration error');
    expect(firstPass).toEqual([latestPr1, pr2]);

    const secondPass: SynchronizeState[] = [];
    const recovered = await afterRestart.recover((timer) => {
      secondPass.push(structuredClone(timer));
    });
    expect(recovered).toEqual([latestPr1, pr2]);
    expect(secondPass).toEqual([latestPr1, pr2]);

    // Stale and duplicate timer firings for PR 1 and PR 2.
    expect(await afterRestart.release(stalePr1, latestPr1.deadline)).toBeUndefined();
    expect(await afterRestart.release(secondPass[0]!, latestPr1.deadline)).toEqual(
      observation(1, 2, 'pr1-latest'),
    );
    expect(await afterRestart.release(secondPass[0]!, latestPr1.deadline + 1000)).toBeUndefined();
    expect(await afterRestart.release(firstPass[0]!, latestPr1.deadline + 2000)).toBeUndefined();

    expect(await afterRestart.release(secondPass[1]!, pr2.deadline)).toEqual(
      observation(2, 1, 'pr2-head'),
    );
    expect(await afterRestart.release(firstPass[1]!, pr2.deadline + 1000)).toBeUndefined();

    expect(store.intents(scope(1)).map(({ observation: o }) => o)).toEqual([
      observation(1, 2, 'pr1-latest'),
    ]);
    expect(store.intents(scope(2)).map(({ observation: o }) => o)).toEqual([
      observation(2, 1, 'pr2-head'),
    ]);
    expect(await afterRestart.recover(() => {})).toEqual([]);
  });
});
