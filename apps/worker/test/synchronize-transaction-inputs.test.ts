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

class DelayedTransactionalFake implements SynchronizeRecoveryStore {
  private readonly rows = new Map<string, SynchronizeState>();
  readonly scopes: Scope[] = [];
  readonly intents: SynchronizeRunIntent[] = [];
  private releaseOperation?: () => void;
  private operationGate: Promise<void> | undefined;

  async transact<T>(
    scope: Scope,
    operation: (tx: SynchronizeRecoveryTransaction) => T,
  ): Promise<T> {
    this.scopes.push(structuredClone(scope));
    if (this.operationGate) await this.operationGate;
    const key = `${scope.tenant}/${scope.repository}/${scope.pullRequest}`;
    let staged = this.rows.get(key);
    const tx: SynchronizeRecoveryTransaction = {
      getState: () => staged && structuredClone(staged),
      putState: (state) => {
        staged = structuredClone(state);
      },
      insertIntent: (intent) => {
        this.intents.push(structuredClone(intent));
      },
    };
    const result = operation(tx);
    if (staged) this.rows.set(key, staged);
    return result;
  }

  async listStates(): Promise<SynchronizeState[]> {
    return [...this.rows.values()].map((state) => structuredClone(state));
  }

  delayNext(): void {
    this.operationGate = new Promise<void>((resolve) => {
      this.releaseOperation = resolve;
    });
  }

  start(): void {
    this.releaseOperation?.();
    this.operationGate = undefined;
  }
}

const observation = (pullRequest: number, order: number, head: string) => ({
  tenant: 'tenant',
  repository: 'repo',
  pullRequest,
  order,
  head,
});

describe('synchronize transaction input snapshots', () => {
  it('keeps the captured scope, observation and quiet period while observe waits', async () => {
    const store = new DelayedTransactionalFake();
    const coordinator = new SynchronizeRecoveryCoordinator(store);
    const input = observation(7, 11, 'original-head');
    store.delayNext();
    const pending = coordinator.observe(input, 100, 25);

    input.tenant = 'other-tenant';
    input.repository = 'other-repo';
    input.pullRequest = 8;
    input.order = 99;
    input.head = 'changed-head';
    store.start();

    const result = await pending;
    expect(store.scopes).toEqual([{ tenant: 'tenant', repository: 'repo', pullRequest: 7 }]);
    expect(result).toEqual({
      observation: observation(7, 11, 'original-head'),
      deadline: 125,
      released: false,
    });
    expect(await store.listStates()).toEqual([result]);
    result.observation.head = 'mutated-return';
    expect((await store.listStates())[0]?.observation.head).toBe('original-head');
  });

  it('keeps a detached timer identity and scope while release waits, and rejects it as stale', async () => {
    const store = new DelayedTransactionalFake();
    const coordinator = new SynchronizeRecoveryCoordinator(store);
    const initial = observation(7, 1, 'current-head');
    const initialState = await coordinator.observe(initial, 0, 20);
    const latestState = await coordinator.observe(observation(7, 2, 'newer-head'), 5, 20);
    store.delayNext();
    const timer = structuredClone(initialState);
    const pending = coordinator.release(timer, 30);

    timer.observation.tenant = 'other-tenant';
    timer.observation.repository = 'other-repo';
    timer.observation.pullRequest = 8;
    timer.observation.order = latestState.observation.order;
    timer.observation.head = latestState.observation.head;
    timer.deadline = latestState.deadline;
    store.start();

    expect(await pending).toBeUndefined();
    expect(store.scopes).toEqual([
      { tenant: 'tenant', repository: 'repo', pullRequest: 7 },
      { tenant: 'tenant', repository: 'repo', pullRequest: 7 },
      { tenant: 'tenant', repository: 'repo', pullRequest: 7 },
    ]);
    expect(await store.listStates()).toEqual([latestState]);
    expect(store.intents).toEqual([]);
  });
});
