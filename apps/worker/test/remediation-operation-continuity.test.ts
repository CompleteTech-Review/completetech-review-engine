import { describe, expect, it, vi } from 'vitest';
import {
  executeRemediationCycles,
  type CycleOperations,
  type CycleRecord,
  type CycleStore,
} from '../src/remediation-cycles.js';

const node = {
  id: 'review',
  type: 're_review',
  dependsOn: ['start'],
  config: { maxIterations: 3, scope: 'changed_files', timeoutMs: 1000, maxCostMicrousd: 100 },
} as const;

const base = { runId: 'run-continuity', node };

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface StoreEvent {
  op: 'withLock:enter' | 'withLock:exit' | 'list' | 'append';
  lockHeld: boolean;
  sameReceiver: boolean;
  cycle?: number;
}

function createRecordingStore(
  initial: CycleRecord[] = [],
  options: { lockGate?: Promise<void> } = {},
) {
  const records = structuredClone(initial);
  const events: StoreEvent[] = [];
  let lockHeld = false;
  let lockCount = 0;

  const store: CycleStore = {
    async withLock<T>(
      this: CycleStore,
      _key: { runId: string; nodeId: string },
      operation: () => Promise<T>,
    ) {
      const sameReceiver = this === store;
      if (options.lockGate) await options.lockGate;
      lockCount += 1;
      lockHeld = true;
      events.push({ op: 'withLock:enter', lockHeld, sameReceiver });
      try {
        return await operation();
      } finally {
        events.push({ op: 'withLock:exit', lockHeld, sameReceiver });
        lockHeld = false;
      }
    },
    async list(this: CycleStore) {
      events.push({ op: 'list', lockHeld, sameReceiver: this === store });
      return structuredClone(records);
    },
    async append(this: CycleStore, record: CycleRecord) {
      events.push({
        op: 'append',
        lockHeld,
        sameReceiver: this === store,
        cycle: record.cycle,
      });
      records.push(structuredClone(record));
    },
  };

  return {
    store,
    records,
    events,
    get lockCount() {
      return lockCount;
    },
  };
}

describe('remediation operation continuity', () => {
  it('keeps list, verify and append on the initial store and receivers across mid-flight mutations', async () => {
    const lockGate = createDeferred();
    const verify1Gate = createDeferred<{
      outcome: 'unresolved' | 'resolved';
      evidenceRefs: string[];
    }>();
    const verify2Gate = createDeferred<{
      outcome: 'unresolved' | 'resolved';
      evidenceRefs: string[];
    }>();

    const primary = createRecordingStore([], { lockGate: lockGate.promise });
    const replacement = createRecordingStore();

    const verifyReceivers: CycleOperations[] = [];
    const verifyCalls: number[] = [];
    const replacementVerify = vi.fn(async () => ({
      outcome: 'resolved' as const,
      evidenceRefs: ['replacement/proof'],
    }));

    const operations: CycleOperations = {
      store: primary.store,
      async verify(this: CycleOperations, { cycle }) {
        verifyReceivers.push(this);
        verifyCalls.push(cycle);
        if (cycle === 1) return verify1Gate.promise;
        return verify2Gate.promise;
      },
    };
    const originalVerify = operations.verify;

    const execution = executeRemediationCycles(base, operations);

    // Swap operations.store while the initial store is still acquiring its lock.
    operations.store = replacement.store;
    lockGate.resolve();

    // Wait until cycle 1 verification is in flight, then replace store.append and store.list.
    await vi.waitFor(() => {
      expect(verifyCalls).toEqual([1]);
    });
    const replacementAppend = vi.fn(async () => {
      throw new Error('replacement append must not run');
    });
    const replacementList = vi.fn(async () => {
      throw new Error('replacement list must not run');
    });
    primary.store.append = replacementAppend;
    primary.store.list = replacementList;

    // Complete cycle 1 as unresolved and replace verify before cycle 2 begins.
    operations.verify = replacementVerify;
    verify1Gate.resolve({ outcome: 'unresolved', evidenceRefs: ['proof/1'] });
    await vi.waitFor(() => {
      expect(primary.records).toHaveLength(1);
    });

    await vi.waitFor(() => {
      expect(verifyCalls).toEqual([1, 2]);
    });
    verify2Gate.resolve({ outcome: 'resolved', evidenceRefs: ['proof/2'] });

    const result = await execution;
    expect(result).toEqual({ outcome: 'resolved', cycles: 2 });

    // Every read and write remained under the initial lock with the original receiver.
    expect(primary.lockCount).toBe(1);
    expect(primary.events.map((e) => e.op)).toEqual([
      'withLock:enter',
      'list',
      'append',
      'append',
      'withLock:exit',
    ]);
    expect(primary.events.every((e) => e.lockHeld && e.sameReceiver)).toBe(true);
    expect(primary.records.map((r) => [r.cycle, r.outcome, r.evidenceRefs])).toEqual([
      [1, 'unresolved', ['proof/1']],
      [2, 'resolved', ['proof/2']],
    ]);

    // Replacement store and swapped methods/callbacks were never used during this execution.
    expect(replacement.events).toEqual([]);
    expect(replacement.records).toEqual([]);
    expect(replacementAppend).not.toHaveBeenCalled();
    expect(replacementList).not.toHaveBeenCalled();
    expect(replacementVerify).not.toHaveBeenCalled();
    expect(verifyReceivers).toEqual([operations, operations]);
    expect(operations.verify).toBe(replacementVerify);
    expect(originalVerify).not.toBe(replacementVerify);

    // A fresh invocation can select the replacement store and replacement verify callback.
    const freshResult = await executeRemediationCycles(base, operations);
    expect(freshResult).toEqual({ outcome: 'resolved', cycles: 1 });
    expect(replacementVerify).toHaveBeenCalledTimes(1);
    expect(replacement.lockCount).toBe(1);
    expect(replacement.events.map((e) => e.op)).toEqual([
      'withLock:enter',
      'list',
      'append',
      'withLock:exit',
    ]);
    expect(replacement.records.map((r) => [r.cycle, r.outcome, r.evidenceRefs])).toEqual([
      [1, 'resolved', ['replacement/proof']],
    ]);
  });

  it('rejects an invalid prefix from the initial store even when the caller swaps stores during lock acquisition', async () => {
    const lockGate = createDeferred();
    const invalidPrefix: CycleRecord[] = [
      {
        runId: base.runId,
        nodeId: node.id,
        nodeConfig: { ...node.config },
        dependsOn: [...node.dependsOn],
        cycle: 2,
        scope: node.config.scope,
        outcome: 'unresolved',
        evidenceRefs: ['proof/gap'],
      },
    ];
    const primary = createRecordingStore(invalidPrefix, { lockGate: lockGate.promise });
    const replacement = createRecordingStore();
    const verify = vi.fn(async () => ({
      outcome: 'resolved' as const,
      evidenceRefs: ['proof/unexpected'],
    }));

    const operations: CycleOperations = { store: primary.store, verify };
    const execution = executeRemediationCycles(base, operations);

    operations.store = replacement.store;
    lockGate.resolve();

    await expect(execution).rejects.toThrow('Invalid cycle history');
    expect(primary.events.map((e) => e.op)).toEqual(['withLock:enter', 'list', 'withLock:exit']);
    expect(primary.events.every((e) => e.lockHeld && e.sameReceiver)).toBe(true);
    expect(replacement.events).toEqual([]);
    expect(verify).not.toHaveBeenCalled();
    expect(primary.records).toEqual(invalidPrefix);
  });

  it('retains cap enforcement when verify is replaced between unresolved cycles', async () => {
    const primary = createRecordingStore();
    const replacement = createRecordingStore();
    const verify1Gate = createDeferred<{
      outcome: 'unresolved' | 'resolved';
      evidenceRefs: string[];
    }>();
    const verifyCalls: number[] = [];
    const replacementVerify = vi.fn(async () => ({
      outcome: 'resolved' as const,
      evidenceRefs: ['replacement/proof'],
    }));

    const operations: CycleOperations = {
      store: primary.store,
      async verify({ cycle }) {
        verifyCalls.push(cycle);
        if (cycle === 1) return verify1Gate.promise;
        return { outcome: 'unresolved', evidenceRefs: [`proof/${cycle}`] };
      },
    };

    const execution = executeRemediationCycles({ ...base, verificationCap: 2 }, operations);

    await vi.waitFor(() => {
      expect(verifyCalls).toEqual([1]);
    });
    operations.store = replacement.store;
    operations.verify = replacementVerify;
    verify1Gate.resolve({ outcome: 'unresolved', evidenceRefs: ['proof/1'] });

    expect(await execution).toEqual({ outcome: 'incomplete', cycles: 2 });
    expect(verifyCalls).toEqual([1, 2]);
    expect(replacementVerify).not.toHaveBeenCalled();
    expect(primary.records.map((r) => [r.cycle, r.outcome])).toEqual([
      [1, 'unresolved'],
      [2, 'unresolved'],
    ]);
    expect(replacement.events).toEqual([]);
  });

  it('retains cancellation semantics on the initial store and records the completed cycle once', async () => {
    const controller = new AbortController();
    const primary = createRecordingStore();
    const replacement = createRecordingStore();
    const verify1Gate = createDeferred<{
      outcome: 'unresolved' | 'resolved';
      evidenceRefs: string[];
    }>();
    const verifyCalls: number[] = [];
    const replacementVerify = vi.fn(async () => ({
      outcome: 'resolved' as const,
      evidenceRefs: ['replacement/proof'],
    }));

    const operations: CycleOperations = {
      store: primary.store,
      async verify({ cycle }) {
        verifyCalls.push(cycle);
        if (cycle === 1) return verify1Gate.promise;
        throw new Error('cycle 2 must not run after abort');
      },
    };

    const execution = executeRemediationCycles({ ...base, signal: controller.signal }, operations);

    await vi.waitFor(() => {
      expect(verifyCalls).toEqual([1]);
    });
    operations.store = replacement.store;
    operations.verify = replacementVerify;
    primary.store.append = vi.fn(async () => {
      throw new Error('replacement append must not run');
    });
    controller.abort(new Error('cancelled during verification'));
    verify1Gate.resolve({ outcome: 'unresolved', evidenceRefs: ['proof/1'] });

    await expect(execution).rejects.toThrow('cancelled during verification');
    expect(primary.events.map((e) => e.op)).toEqual([
      'withLock:enter',
      'list',
      'append',
      'withLock:exit',
    ]);
    expect(primary.events.every((e) => e.lockHeld && e.sameReceiver)).toBe(true);
    expect(primary.records.map((r) => [r.cycle, r.outcome, r.evidenceRefs])).toEqual([
      [1, 'unresolved', ['proof/1']],
    ]);
    expect(replacement.events).toEqual([]);
    expect(replacementVerify).not.toHaveBeenCalled();

    // Subsequent call uses the replacement store and completes cleanly.
    expect(await executeRemediationCycles(base, operations)).toEqual({
      outcome: 'resolved',
      cycles: 1,
    });
    expect(replacementVerify).toHaveBeenCalledTimes(1);
    expect(replacement.records).toHaveLength(1);
  });
});
