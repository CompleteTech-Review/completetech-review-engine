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

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createQueuedStore() {
  const records: CycleRecord[] = [];
  const tails = new Map<string, Promise<void>>();
  const requests = new Map<string, number>();
  const requested = deferred<void>();
  const appendEntered = deferred<void>();
  const releaseAppend = deferred<void>();
  const firstAppendError = new Error('append acknowledgement lost after commit');
  let appendCount = 0;
  let listCount = 0;
  const keyOf = (key: { runId: string; nodeId: string }) => `${key.runId}:${key.nodeId}`;

  const store: CycleStore = {
    async withLock(key, operation) {
      const id = keyOf(key);
      const count = (requests.get(id) ?? 0) + 1;
      requests.set(id, count);
      requested.resolve();
      const previous = tails.get(id) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      tails.set(id, current);
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
    async list(key) {
      listCount += 1;
      return structuredClone(
        records.filter((record) => record.runId === key.runId && record.nodeId === key.nodeId),
      );
    },
    async append(record) {
      appendCount += 1;
      records.push(structuredClone(record));
      if (appendCount === 1) {
        appendEntered.resolve();
        await releaseAppend.promise;
        throw firstAppendError;
      }
    },
  };

  return {
    store,
    records,
    requested: () => requested.promise,
    appendEntered: appendEntered.promise,
    releaseAppend: () => releaseAppend.resolve(),
    requestCount: (runId: string) => requests.get(`${runId}:review`) ?? 0,
    listCount: () => listCount,
    appendCount: () => appendCount,
  };
}

async function waitForRequests(store: ReturnType<typeof createQueuedStore>, count: number) {
  while (store.requestCount('run') < count) {
    await store.requested();
    await Promise.resolve();
  }
}

describe('cancelled remediation lock waiters', () => {
  it('skips a cancelled waiter and lets the survivor resume an unresolved commit within its cap', async () => {
    const queued = createQueuedStore();
    const firstVerify = vi.fn(async () => ({
      outcome: 'unresolved' as const,
      evidenceRefs: ['evidence/1'],
    }));
    const first = executeRemediationCycles(base, { store: queued.store, verify: firstVerify });
    await queued.appendEntered;

    const controller = new AbortController();
    const cancelledVerify = vi.fn(async () => ({
      outcome: 'resolved' as const,
      evidenceRefs: ['should-not-verify'],
    }));
    const cancelled = executeRemediationCycles(
      { ...base, signal: controller.signal },
      { store: queued.store, verify: cancelledVerify },
    );
    await waitForRequests(queued, 2);
    controller.abort(new Error('waiter cancelled'));

    const survivorCycles: number[] = [];
    const survivorVerify = vi.fn(async ({ cycle }: { cycle: number }) => {
      survivorCycles.push(cycle);
      return { outcome: 'unresolved' as const, evidenceRefs: [`evidence/${cycle}`] };
    });
    const survivor = executeRemediationCycles(
      { ...base, verificationCap: 2 },
      { store: queued.store, verify: survivorVerify },
    );
    await waitForRequests(queued, 3);

    queued.releaseAppend();
    await expect(first).rejects.toThrow('append acknowledgement lost after commit');
    await expect(cancelled).rejects.toThrow('waiter cancelled');
    expect(await survivor).toEqual({ outcome: 'incomplete', cycles: 2 });

    expect(firstVerify).toHaveBeenCalledTimes(1);
    expect(cancelledVerify).not.toHaveBeenCalled();
    expect(survivorCycles).toEqual([2]);
    expect(queued.listCount()).toBe(2);
    expect(queued.appendCount()).toBe(2);
    expect(queued.records.map((record) => record.cycle)).toEqual([1, 2]);
    expect(queued.records.map((record) => record.outcome)).toEqual(['unresolved', 'unresolved']);
  });

  it('replays a committed resolution and allows another run to proceed while the first lock is held', async () => {
    const queued = createQueuedStore();
    const firstVerify = vi.fn(async () => ({
      outcome: 'resolved' as const,
      evidenceRefs: ['proof/1'],
    }));
    const first = executeRemediationCycles(base, { store: queued.store, verify: firstVerify });
    await queued.appendEntered;

    const controller = new AbortController();
    const cancelledVerify = vi.fn(async () => ({
      outcome: 'unresolved' as const,
      evidenceRefs: ['should-not-verify'],
    }));
    const cancelled = executeRemediationCycles(
      { ...base, signal: controller.signal },
      { store: queued.store, verify: cancelledVerify },
    );
    await waitForRequests(queued, 2);
    controller.abort(new Error('waiter cancelled'));

    const otherRunVerify = vi.fn(async () => ({
      outcome: 'resolved' as const,
      evidenceRefs: ['other-run/proof'],
    }));
    expect(
      await executeRemediationCycles(
        { ...base, runId: 'other-run' },
        { store: queued.store, verify: otherRunVerify },
      ),
    ).toEqual({ outcome: 'resolved', cycles: 1 });

    const survivorVerify = vi.fn(async () => ({
      outcome: 'unresolved' as const,
      evidenceRefs: ['should-not-verify'],
    }));
    const survivor = executeRemediationCycles(base, {
      store: queued.store,
      verify: survivorVerify,
    });
    await waitForRequests(queued, 3);

    queued.releaseAppend();
    await expect(first).rejects.toThrow('append acknowledgement lost after commit');
    await expect(cancelled).rejects.toThrow('waiter cancelled');
    expect(await survivor).toEqual({ outcome: 'resolved', cycles: 1 });

    expect(cancelledVerify).not.toHaveBeenCalled();
    expect(survivorVerify).not.toHaveBeenCalled();
    expect(otherRunVerify).toHaveBeenCalledTimes(1);
    expect(queued.records.map(({ runId, cycle, outcome }) => [runId, cycle, outcome])).toEqual([
      ['run', 1, 'resolved'],
      ['other-run', 1, 'resolved'],
    ]);
  });
});
