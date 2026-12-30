import { describe, expect, it, vi } from 'vitest';
import {
  executeRemediationCycles,
  type CycleRecord,
  type CycleStore,
} from '../src/remediation-cycles.js';

const node = {
  id: 'review',
  type: 're_review',
  dependsOn: ['start'],
  config: { maxIterations: 3, scope: 'changed_files', timeoutMs: 1000, maxCostMicrousd: 100 },
} as const;
const base = { runId: 'run', node };

type VerificationResult = { outcome: 'resolved' | 'unresolved'; evidenceRefs: string[] };

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createLockedStore(
  initial: CycleRecord[] = [],
  hooks: {
    beforeAppend?: (record: CycleRecord) => Promise<void>;
  } = {},
) {
  const records = structuredClone(initial);
  let tail = Promise.resolve();
  let activeHolders = 0;
  let acquires = 0;
  let releases = 0;
  let appendCalls = 0;
  let listCalls = 0;

  const store: CycleStore = {
    async withLock(_key, operation) {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      acquires += 1;
      activeHolders += 1;
      try {
        return await operation();
      } finally {
        activeHolders -= 1;
        releases += 1;
        release();
      }
    },
    async list() {
      listCalls += 1;
      return structuredClone(records);
    },
    async append(record) {
      appendCalls += 1;
      if (hooks.beforeAppend) {
        await hooks.beforeAppend(structuredClone(record));
      }
      records.push(structuredClone(record));
    },
  };

  return {
    store,
    snapshot: () => structuredClone(records),
    stats: () => ({ activeHolders, acquires, releases, appendCalls, listCalls }),
    async expectLockReleased() {
      expect(activeHolders).toBe(0);
      expect(releases).toBe(acquires);
      let reacquired = false;
      await store.withLock({ runId: base.runId, nodeId: node.id }, async () => {
        reacquired = true;
      });
      expect(reacquired).toBe(true);
    },
  };
}

describe('remediation interruption matrix', () => {
  it('commits nothing and releases the lock when the verifier rejects on abort during verification', async () => {
    const controller = new AbortController();
    const abortReason = new Error('verification aborted');
    const verifyStarted = createDeferred<void>();
    const verifyResult = createDeferred<VerificationResult>();
    const store = createLockedStore();

    const verify = vi.fn(async ({ signal }: { signal?: AbortSignal }) => {
      verifyStarted.resolve();
      signal?.addEventListener('abort', () => verifyResult.reject(signal.reason), { once: true });
      return verifyResult.promise;
    });

    const execution = executeRemediationCycles(
      { ...base, signal: controller.signal },
      { store: store.store, verify },
    );

    await verifyStarted.promise;
    expect(store.stats().activeHolders).toBe(1);

    controller.abort(abortReason);
    await expect(execution).rejects.toBe(abortReason);

    expect(verify).toHaveBeenCalledTimes(1);
    expect(store.stats().appendCalls).toBe(0);
    expect(store.snapshot()).toEqual([]);
    await store.expectLockReleased();

    const replayStore = createLockedStore(store.snapshot());
    const replayCycles: number[] = [];
    const replayVerify = vi.fn(async ({ cycle }: { cycle: number }) => {
      replayCycles.push(cycle);
      return { outcome: 'resolved' as const, evidenceRefs: [`proof/cycle-${cycle}`] };
    });

    expect(
      await executeRemediationCycles(base, { store: replayStore.store, verify: replayVerify }),
    ).toEqual({ outcome: 'resolved', cycles: 1 });
    expect(replayCycles).toEqual([1]);
    expect(replayStore.snapshot()).toMatchObject([
      { cycle: 1, outcome: 'resolved', evidenceRefs: ['proof/cycle-1'] },
    ]);
  });

  it('commits a valid unresolved observation returned after abort and resumes at the next cycle', async () => {
    const controller = new AbortController();
    const abortReason = new Error('cancelled during verification');
    const verifyStarted = createDeferred<void>();
    const verifyResult = createDeferred<VerificationResult>();
    const store = createLockedStore();

    const verify = vi.fn(async () => {
      verifyStarted.resolve();
      return verifyResult.promise;
    });

    const execution = executeRemediationCycles(
      { ...base, signal: controller.signal },
      { store: store.store, verify },
    );

    await verifyStarted.promise;
    expect(store.stats().activeHolders).toBe(1);

    controller.abort(abortReason);
    verifyResult.resolve({ outcome: 'unresolved', evidenceRefs: ['evidence/cycle-1'] });
    await expect(execution).rejects.toBe(abortReason);

    expect(verify).toHaveBeenCalledTimes(1);
    expect(store.snapshot()).toMatchObject([
      { cycle: 1, outcome: 'unresolved', evidenceRefs: ['evidence/cycle-1'] },
    ]);
    await store.expectLockReleased();

    const replayStore = createLockedStore(store.snapshot());
    const replayCycles: number[] = [];
    const replayVerify = vi.fn(async ({ cycle }: { cycle: number }) => {
      replayCycles.push(cycle);
      return { outcome: 'unresolved' as const, evidenceRefs: [`evidence/cycle-${cycle}`] };
    });

    expect(
      await executeRemediationCycles(base, { store: replayStore.store, verify: replayVerify }),
    ).toEqual({ outcome: 'incomplete', cycles: 3 });
    expect(replayCycles).toEqual([2, 3]);
    expect(replayStore.snapshot().map((record) => record.cycle)).toEqual([1, 2, 3]);
    expect(replayStore.snapshot().map((record) => record.evidenceRefs)).toEqual([
      ['evidence/cycle-1'],
      ['evidence/cycle-2'],
      ['evidence/cycle-3'],
    ]);
  });

  it('commits a valid resolved observation returned after abort and never repeats verification on replay', async () => {
    const controller = new AbortController();
    const abortReason = new Error('cancelled after verifier resolved');
    const verifyStarted = createDeferred<void>();
    const verifyResult = createDeferred<VerificationResult>();
    const store = createLockedStore();

    const verify = vi.fn(async () => {
      verifyStarted.resolve();
      return verifyResult.promise;
    });

    const execution = executeRemediationCycles(
      { ...base, signal: controller.signal },
      { store: store.store, verify },
    );

    await verifyStarted.promise;
    controller.abort(abortReason);
    verifyResult.resolve({ outcome: 'resolved', evidenceRefs: ['proof/cycle-1'] });
    await expect(execution).rejects.toBe(abortReason);

    expect(store.snapshot()).toMatchObject([
      { cycle: 1, outcome: 'resolved', evidenceRefs: ['proof/cycle-1'] },
    ]);
    await store.expectLockReleased();

    const replayStore = createLockedStore(store.snapshot());
    const replayVerify = vi.fn(async () => ({
      outcome: 'unresolved' as const,
      evidenceRefs: ['should-not-run'],
    }));

    expect(
      await executeRemediationCycles(base, { store: replayStore.store, verify: replayVerify }),
    ).toEqual({ outcome: 'resolved', cycles: 1 });
    expect(replayVerify).not.toHaveBeenCalled();
    expect(replayStore.snapshot()).toMatchObject([
      { cycle: 1, outcome: 'resolved', evidenceRefs: ['proof/cycle-1'] },
    ]);
  });

  it('commits an unresolved record when aborted while append is pending and resumes at the next cycle', async () => {
    const controller = new AbortController();
    const abortReason = new Error('cancelled during unresolved append');
    const appendStarted = createDeferred<void>();
    const appendGate = createDeferred<void>();
    const store = createLockedStore([], {
      beforeAppend: async () => {
        appendStarted.resolve();
        await appendGate.promise;
      },
    });

    const verify = vi.fn(async () => ({
      outcome: 'unresolved' as const,
      evidenceRefs: ['evidence/append-1'],
    }));

    const execution = executeRemediationCycles(
      { ...base, signal: controller.signal },
      { store: store.store, verify },
    );

    await appendStarted.promise;
    expect(store.stats().activeHolders).toBe(1);

    controller.abort(abortReason);
    appendGate.resolve();
    await expect(execution).rejects.toBe(abortReason);

    expect(verify).toHaveBeenCalledTimes(1);
    expect(store.snapshot()).toMatchObject([
      { cycle: 1, outcome: 'unresolved', evidenceRefs: ['evidence/append-1'] },
    ]);
    await store.expectLockReleased();

    const replayStore = createLockedStore(store.snapshot());
    const replayCycles: number[] = [];
    const replayVerify = vi.fn(async ({ cycle }: { cycle: number }) => {
      replayCycles.push(cycle);
      return { outcome: 'unresolved' as const, evidenceRefs: [`evidence/append-${cycle}`] };
    });

    expect(
      await executeRemediationCycles(
        { ...base, verificationCap: 2 },
        { store: replayStore.store, verify: replayVerify },
      ),
    ).toEqual({ outcome: 'incomplete', cycles: 2 });
    expect(replayCycles).toEqual([2]);
    expect(replayStore.snapshot().map((record) => record.evidenceRefs)).toEqual([
      ['evidence/append-1'],
      ['evidence/append-2'],
    ]);
  });

  it('commits a resolved record when aborted while append is pending and skips replay verification', async () => {
    const controller = new AbortController();
    const abortReason = new Error('cancelled during resolved append');
    const appendStarted = createDeferred<void>();
    const appendGate = createDeferred<void>();
    const store = createLockedStore([], {
      beforeAppend: async () => {
        appendStarted.resolve();
        await appendGate.promise;
      },
    });

    const verify = vi.fn(async () => ({
      outcome: 'resolved' as const,
      evidenceRefs: ['proof/append-1'],
    }));

    const execution = executeRemediationCycles(
      { ...base, signal: controller.signal },
      { store: store.store, verify },
    );

    await appendStarted.promise;
    expect(store.stats().activeHolders).toBe(1);

    controller.abort(abortReason);
    appendGate.resolve();
    await expect(execution).rejects.toBe(abortReason);

    expect(store.snapshot()).toMatchObject([
      { cycle: 1, outcome: 'resolved', evidenceRefs: ['proof/append-1'] },
    ]);
    await store.expectLockReleased();

    const replayStore = createLockedStore(store.snapshot());
    const replayVerify = vi.fn(async () => ({
      outcome: 'unresolved' as const,
      evidenceRefs: ['should-not-run'],
    }));

    expect(
      await executeRemediationCycles(base, { store: replayStore.store, verify: replayVerify }),
    ).toEqual({ outcome: 'resolved', cycles: 1 });
    expect(replayVerify).not.toHaveBeenCalled();
  });

  it('does not advance or commit when append fails after abort and replays the same cycle', async () => {
    const controller = new AbortController();
    const appendStarted = createDeferred<void>();
    const appendGate = createDeferred<void>();
    const appendFailure = new Error('append aborted before commit');
    const store = createLockedStore([], {
      beforeAppend: async () => {
        appendStarted.resolve();
        await appendGate.promise;
      },
    });

    const verify = vi.fn(async () => ({
      outcome: 'unresolved' as const,
      evidenceRefs: ['evidence/uncommitted'],
    }));

    const execution = executeRemediationCycles(
      { ...base, signal: controller.signal },
      { store: store.store, verify },
    );

    await appendStarted.promise;
    controller.abort(new Error('caller cancelled'));
    appendGate.reject(appendFailure);
    await expect(execution).rejects.toBe(appendFailure);

    expect(store.snapshot()).toEqual([]);
    await store.expectLockReleased();

    const replayStore = createLockedStore(store.snapshot());
    const replayCycles: number[] = [];
    const replayVerify = vi.fn(async ({ cycle }: { cycle: number }) => {
      replayCycles.push(cycle);
      return { outcome: 'resolved' as const, evidenceRefs: [`proof/retry-${cycle}`] };
    });

    expect(
      await executeRemediationCycles(base, { store: replayStore.store, verify: replayVerify }),
    ).toEqual({ outcome: 'resolved', cycles: 1 });
    expect(replayCycles).toEqual([1]);
    expect(replayStore.snapshot()).toMatchObject([
      { cycle: 1, outcome: 'resolved', evidenceRefs: ['proof/retry-1'] },
    ]);
  });

  it('stops further calls on replay when an interrupted final cycle reaches the cap', async () => {
    const initial: CycleRecord[] = [
      {
        runId: base.runId,
        nodeId: node.id,
        nodeConfig: { ...node.config },
        dependsOn: [...node.dependsOn],
        cycle: 1,
        scope: node.config.scope,
        outcome: 'unresolved',
        evidenceRefs: ['evidence/cycle-1'],
      },
    ];
    const controller = new AbortController();
    const abortReason = new Error('cancelled at cap');
    const verifyStarted = createDeferred<void>();
    const verifyResult = createDeferred<VerificationResult>();
    const store = createLockedStore(initial);

    const verify = vi.fn(async ({ cycle }: { cycle: number }) => {
      expect(cycle).toBe(2);
      verifyStarted.resolve();
      return verifyResult.promise;
    });

    const execution = executeRemediationCycles(
      { ...base, verificationCap: 2, signal: controller.signal },
      { store: store.store, verify },
    );

    await verifyStarted.promise;
    controller.abort(abortReason);
    verifyResult.resolve({ outcome: 'unresolved', evidenceRefs: ['evidence/cycle-2'] });
    await expect(execution).rejects.toBe(abortReason);

    expect(store.snapshot().map((record) => record.cycle)).toEqual([1, 2]);
    expect(store.snapshot().map((record) => record.evidenceRefs)).toEqual([
      ['evidence/cycle-1'],
      ['evidence/cycle-2'],
    ]);
    await store.expectLockReleased();

    const replayStore = createLockedStore(store.snapshot());
    const replayVerify = vi.fn(async () => ({
      outcome: 'unresolved' as const,
      evidenceRefs: ['should-not-run'],
    }));

    expect(
      await executeRemediationCycles(
        { ...base, verificationCap: 2 },
        { store: replayStore.store, verify: replayVerify },
      ),
    ).toEqual({ outcome: 'incomplete', cycles: 2 });
    expect(replayVerify).not.toHaveBeenCalled();
  });

  it('releases the lock to a waiting caller so it observes the committed interrupted cycle', async () => {
    const controller = new AbortController();
    const abortReason = new Error('first caller cancelled');
    const verifyStarted = createDeferred<void>();
    const verifyResult = createDeferred<VerificationResult>();
    const store = createLockedStore();

    const firstVerify = vi.fn(async () => {
      verifyStarted.resolve();
      return verifyResult.promise;
    });
    const secondVerify = vi.fn(async ({ cycle }: { cycle: number }) => ({
      outcome: 'resolved' as const,
      evidenceRefs: [`proof/cycle-${cycle}`],
    }));

    const first = executeRemediationCycles(
      { ...base, signal: controller.signal },
      { store: store.store, verify: firstVerify },
    );
    await verifyStarted.promise;

    const second = executeRemediationCycles(base, { store: store.store, verify: secondVerify });
    expect(secondVerify).not.toHaveBeenCalled();

    controller.abort(abortReason);
    verifyResult.resolve({ outcome: 'unresolved', evidenceRefs: ['evidence/cycle-1'] });

    await expect(first).rejects.toBe(abortReason);
    expect(await second).toEqual({ outcome: 'resolved', cycles: 2 });
    expect(firstVerify).toHaveBeenCalledTimes(1);
    expect(secondVerify).toHaveBeenCalledTimes(1);
    expect(store.snapshot().map((record) => record.evidenceRefs)).toEqual([
      ['evidence/cycle-1'],
      ['proof/cycle-2'],
    ]);
    await store.expectLockReleased();
  });
});
