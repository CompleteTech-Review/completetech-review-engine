import { describe, expect, it, vi } from 'vitest';
import {
  executeRemediationCycles,
  type CycleOperations,
  type CycleRecord,
  type CycleStore,
} from '../src/remediation-cycles.js';

const NODE = {
  id: 'shared-remediation-node',
  type: 're_review',
  dependsOn: ['review'],
  config: {
    maxIterations: 3,
    scope: 'changed_files',
    timeoutMs: 1000,
    maxCostMicrousd: 100,
  },
} as const;

interface Key {
  runId: string;
  nodeId: string;
}

function keyId(key: Key): string {
  return JSON.stringify([key.runId, key.nodeId]);
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function memoryStore(initial: readonly CycleRecord[] = []) {
  const records = new Map<string, CycleRecord[]>();
  const tails = new Map<string, Promise<void>>();
  const queued = new Map<string, number>();
  const secondWaiters = new Map<string, ReturnType<typeof deferred>>();
  for (const record of initial) {
    const id = keyId({ runId: record.runId, nodeId: record.nodeId });
    records.set(id, [...(records.get(id) ?? []), structuredClone(record)]);
  }

  const store: CycleStore = {
    async withLock(key, operation) {
      const id = keyId(key);
      const previous = tails.get(id) ?? Promise.resolve();
      const count = (queued.get(id) ?? 0) + 1;
      queued.set(id, count);
      if (count === 2) secondWaiters.get(id)?.resolve();
      let unlock!: () => void;
      const current = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      tails.set(id, current);
      await previous;
      try {
        return await operation();
      } finally {
        unlock();
      }
    },
    async list(key) {
      return structuredClone(records.get(keyId(key)) ?? []);
    },
    async append(record) {
      const id = keyId({ runId: record.runId, nodeId: record.nodeId });
      records.set(id, [...(records.get(id) ?? []), structuredClone(record)]);
    },
  };

  return {
    store,
    whenSecondWaiter(key: Key) {
      const id = keyId(key);
      let signal = secondWaiters.get(id);
      if (!signal) {
        signal = deferred();
        secondWaiters.set(id, signal);
      }
      return signal.promise;
    },
    snapshot() {
      return [...records.values()].flatMap((bucket) => structuredClone(bucket));
    },
  };
}

describe('remediation run lock isolation', () => {
  it('keeps same-node runs independent, cancels a queued retry, and replays copied histories', async () => {
    const firstRun = 'run-resolves';
    const siblingRun = 'run-exhausts';
    const firstKey = { runId: firstRun, nodeId: NODE.id };
    const store = memoryStore();
    const firstEntered = deferred();
    const releaseFirst = deferred();

    const verifyFirst = vi.fn<CycleOperations['verify']>(async ({ runId, node, cycle }) => {
      expect(runId).toBe(firstRun);
      expect(node.id).toBe(NODE.id);
      expect(cycle).toBe(1);
      firstEntered.resolve();
      await releaseFirst.promise;
      return { outcome: 'resolved', evidenceRefs: ['evidence/resolved-run/cycle-1'] };
    });
    const verifySibling = vi.fn<CycleOperations['verify']>(async ({ runId, node, cycle }) => {
      expect(runId).toBe(siblingRun);
      expect(node.id).toBe(NODE.id);
      return {
        outcome: 'unresolved',
        evidenceRefs: [`evidence/exhausted-run/cycle-${cycle}`],
      };
    });

    const first = executeRemediationCycles(
      { runId: firstRun, node: NODE },
      { store: store.store, verify: verifyFirst },
    );
    await firstEntered.promise;

    const sibling = executeRemediationCycles(
      { runId: siblingRun, node: NODE, verificationCap: 2 },
      { store: store.store, verify: verifySibling },
    );
    // The sibling reaches its own cap while the first run remains inside verification.
    await expect(sibling).resolves.toEqual({ outcome: 'incomplete', cycles: 2 });
    expect(verifySibling.mock.calls.map(([input]) => input.cycle)).toEqual([1, 2]);
    expect(verifyFirst).toHaveBeenCalledTimes(1);

    const controller = new AbortController();
    const queued = store.whenSecondWaiter(firstKey);
    const waitingRetry = executeRemediationCycles(
      { runId: firstRun, node: NODE, signal: controller.signal },
      { store: store.store, verify: verifyFirst },
    );
    await queued;
    controller.abort();
    releaseFirst.resolve();

    await expect(first).resolves.toEqual({ outcome: 'resolved', cycles: 1 });
    await expect(waitingRetry).rejects.toBeDefined();
    expect(verifyFirst).toHaveBeenCalledTimes(1);

    const original = store.snapshot();
    const historyFor = (runId: string) =>
      original.filter((record) => record.runId === runId).sort((a, b) => a.cycle - b.cycle);
    const firstHistory = historyFor(firstRun);
    const siblingHistory = historyFor(siblingRun);
    expect(firstHistory.map((record) => record.cycle)).toEqual([1]);
    expect(firstHistory.map((record) => record.evidenceRefs)).toEqual([
      ['evidence/resolved-run/cycle-1'],
    ]);
    expect(firstHistory.map((record) => record.outcome)).toEqual(['resolved']);
    expect(siblingHistory.map((record) => record.cycle)).toEqual([1, 2]);
    expect(siblingHistory.map((record) => record.evidenceRefs)).toEqual([
      ['evidence/exhausted-run/cycle-1'],
      ['evidence/exhausted-run/cycle-2'],
    ]);
    expect(siblingHistory.map((record) => record.outcome)).toEqual(['unresolved', 'unresolved']);

    // Rebuild from detached record copies, then replay each run on its own store.
    const copiedFirst = memoryStore(structuredClone(firstHistory));
    const copiedSibling = memoryStore(structuredClone(siblingHistory));
    const replayFirstVerifier = vi.fn<CycleOperations['verify']>();
    const replaySiblingVerifier = vi.fn<CycleOperations['verify']>();
    await expect(
      executeRemediationCycles(
        { runId: firstRun, node: NODE },
        { store: copiedFirst.store, verify: replayFirstVerifier },
      ),
    ).resolves.toEqual({ outcome: 'resolved', cycles: 1 });
    await expect(
      executeRemediationCycles(
        { runId: siblingRun, node: NODE, verificationCap: 2 },
        { store: copiedSibling.store, verify: replaySiblingVerifier },
      ),
    ).resolves.toEqual({ outcome: 'incomplete', cycles: 2 });
    expect(replayFirstVerifier).not.toHaveBeenCalled();
    expect(replaySiblingVerifier).not.toHaveBeenCalled();
    expect(copiedFirst.snapshot()).toEqual(firstHistory);
    expect(copiedSibling.snapshot()).toEqual(siblingHistory);
  });
});
