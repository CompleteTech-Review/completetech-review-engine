import { describe, expect, it, vi } from 'vitest';
import {
  executeRemediationCycles,
  type CycleOperations,
  type CycleRecord,
  type CycleStore,
} from '../src/remediation-cycles.js';

const RUN_ID = 'run-sibling-isolation';

const nodeA = {
  id: 're-review-a',
  type: 're_review',
  dependsOn: ['review-a'],
  config: {
    maxIterations: 3,
    scope: 'changed_files',
    timeoutMs: 1000,
    maxCostMicrousd: 100,
  },
} as const;

const nodeB = {
  id: 're-review-b',
  type: 're_review',
  dependsOn: ['review-b'],
  config: {
    maxIterations: 3,
    scope: 'affected_agents',
    timeoutMs: 2000,
    maxCostMicrousd: 200,
  },
} as const;

interface CycleKey {
  runId: string;
  nodeId: string;
}

interface Barrier {
  promise: Promise<void>;
  release: () => void;
}

function createBarrier(): Barrier {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function storageKey(key: CycleKey): string {
  return JSON.stringify([key.runId, key.nodeId]);
}

function createKeyedMemoryStore(
  initialBuckets: Iterable<readonly [CycleKey, readonly CycleRecord[]]> = [],
) {
  const buckets = new Map<string, CycleRecord[]>();
  const lockTails = new Map<string, Promise<void>>();
  const activeWaiters = new Map<string, number>();
  const lockAcquisitions = new Map<string, number>();
  const waiterBarriers = new Map<string, Barrier>();

  for (const [key, records] of initialBuckets) {
    buckets.set(storageKey(key), structuredClone([...records]));
  }

  function ensureWaiterBarrier(key: CycleKey): Barrier {
    const id = storageKey(key);
    let barrier = waiterBarriers.get(id);
    if (!barrier) {
      barrier = createBarrier();
      waiterBarriers.set(id, barrier);
    }
    return barrier;
  }

  const store: CycleStore = {
    async withLock(key, operation) {
      const id = storageKey(key);
      const previous = lockTails.get(id) ?? Promise.resolve();
      const acquired = (lockAcquisitions.get(id) ?? 0) + 1;
      lockAcquisitions.set(id, acquired);
      const waiters = (activeWaiters.get(id) ?? 0) + 1;
      activeWaiters.set(id, waiters);
      if (waiters >= 2) {
        ensureWaiterBarrier(key).release();
      }
      let release!: () => void;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      lockTails.set(id, current);
      await previous;
      try {
        return await operation();
      } finally {
        activeWaiters.set(id, (activeWaiters.get(id) ?? 1) - 1);
        release();
      }
    },
    async list(key) {
      return structuredClone(buckets.get(storageKey(key)) ?? []);
    },
    async append(record) {
      const id = storageKey({ runId: record.runId, nodeId: record.nodeId });
      const list = buckets.get(id) ?? [];
      list.push(structuredClone(record));
      buckets.set(id, list);
    },
  };

  function exportPlainRecords(): CycleRecord[] {
    const flat: CycleRecord[] = [];
    for (const records of buckets.values()) {
      for (const record of records) {
        flat.push(record);
      }
    }
    return JSON.parse(JSON.stringify(flat)) as CycleRecord[];
  }

  function placeRawRecord(targetKey: CycleKey, record: CycleRecord): void {
    const id = storageKey(targetKey);
    const list = buckets.get(id) ?? [];
    list.push(JSON.parse(JSON.stringify(record)) as CycleRecord);
    buckets.set(id, list);
  }

  return {
    store,
    exportPlainRecords,
    placeRawRecord,
    waitForContendedCaller: (key: CycleKey) => ensureWaiterBarrier(key).promise,
    lockAcquisitionCount: (key: CycleKey) => lockAcquisitions.get(storageKey(key)) ?? 0,
  };
}

function reconstructStoreFromPlainRecords(records: readonly CycleRecord[]) {
  const grouped = new Map<string, { key: CycleKey; records: CycleRecord[] }>();
  for (const record of records) {
    const key: CycleKey = { runId: record.runId, nodeId: record.nodeId };
    const id = storageKey(key);
    const entry = grouped.get(id) ?? { key, records: [] };
    entry.records.push(record);
    grouped.set(id, entry);
  }
  return createKeyedMemoryStore(
    [...grouped.values()].map((entry) => [entry.key, entry.records] as const),
  );
}

const keyA: CycleKey = { runId: RUN_ID, nodeId: nodeA.id };
const keyB: CycleKey = { runId: RUN_ID, nodeId: nodeB.id };

describe('remediation sibling node isolation and replay', () => {
  it('isolates interleaved sibling nodes with pending second callers, replays in reverse order, and rejects transplanted sibling records before verification', async () => {
    const initial = createKeyedMemoryStore();

    const aCycle1Entered = createBarrier();
    const aCycle1Release = createBarrier();
    const aCycle2Entered = createBarrier();
    const aCycle2Release = createBarrier();

    const bCycle1Entered = createBarrier();
    const bCycle1Release = createBarrier();
    const bCycle2Entered = createBarrier();
    const bCycle2Release = createBarrier();

    const events: string[] = [];

    const verifyA = vi.fn<CycleOperations['verify']>(async ({ runId, node, cycle }) => {
      expect(runId).toBe(RUN_ID);
      expect(node.id).toBe(nodeA.id);
      events.push(`a:${cycle}:enter`);
      if (cycle === 1) {
        aCycle1Entered.release();
        await aCycle1Release.promise;
        events.push('a:1:exit');
        return {
          outcome: 'unresolved' as const,
          evidenceRefs: ['evidence/node-a/cycle-1/unresolved'],
        };
      }
      if (cycle === 2) {
        aCycle2Entered.release();
        await aCycle2Release.promise;
        events.push('a:2:exit');
        return {
          outcome: 'resolved' as const,
          evidenceRefs: ['evidence/node-a/cycle-2/resolved'],
        };
      }
      throw new Error(`Unexpected cycle ${cycle} for ${nodeA.id}`);
    });

    const verifyB = vi.fn<CycleOperations['verify']>(async ({ runId, node, cycle }) => {
      expect(runId).toBe(RUN_ID);
      expect(node.id).toBe(nodeB.id);
      events.push(`b:${cycle}:enter`);
      if (cycle === 1) {
        bCycle1Entered.release();
        await bCycle1Release.promise;
        events.push('b:1:exit');
        return {
          outcome: 'unresolved' as const,
          evidenceRefs: ['evidence/node-b/cycle-1/unresolved'],
        };
      }
      if (cycle === 2) {
        bCycle2Entered.release();
        await bCycle2Release.promise;
        events.push('b:2:exit');
        return {
          outcome: 'unresolved' as const,
          evidenceRefs: ['evidence/node-b/cycle-2/unresolved'],
        };
      }
      throw new Error(`Unexpected cycle ${cycle} for ${nodeB.id}`);
    });

    const callerA1 = executeRemediationCycles(
      { runId: RUN_ID, node: nodeA },
      { store: initial.store, verify: verifyA },
    );
    const callerB1 = executeRemediationCycles(
      { runId: RUN_ID, node: nodeB, verificationCap: 2 },
      { store: initial.store, verify: verifyB },
    );

    // Both sibling nodes must enter cycle 1 concurrently without blocking each other.
    await Promise.all([aCycle1Entered.promise, bCycle1Entered.promise]);

    // Queue a second caller on each key while cycle 1 is still pending.
    const callerA2 = executeRemediationCycles(
      { runId: RUN_ID, node: nodeA },
      { store: initial.store, verify: verifyA },
    );
    const callerB2 = executeRemediationCycles(
      { runId: RUN_ID, node: nodeB, verificationCap: 2 },
      { store: initial.store, verify: verifyB },
    );

    await Promise.all([initial.waitForContendedCaller(keyA), initial.waitForContendedCaller(keyB)]);

    // Interleave completion: B finishes cycle 1 before A finishes cycle 1.
    bCycle1Release.release();
    await bCycle2Entered.promise;

    aCycle1Release.release();
    await aCycle2Entered.promise;

    // A resolves early on cycle 2 while B is still pending on cycle 2.
    aCycle2Release.release();
    const [resultA1, resultA2] = await Promise.all([callerA1, callerA2]);
    expect(resultA1).toEqual({ outcome: 'resolved', cycles: 2 });
    expect(resultA2).toEqual({ outcome: 'resolved', cycles: 2 });

    // B then finishes cycle 2 and exhausts its tighter verification cap of 2.
    bCycle2Release.release();
    const [resultB1, resultB2] = await Promise.all([callerB1, callerB2]);
    expect(resultB1).toEqual({ outcome: 'incomplete', cycles: 2 });
    expect(resultB2).toEqual({ outcome: 'incomplete', cycles: 2 });

    expect(events).toEqual([
      'a:1:enter',
      'b:1:enter',
      'b:1:exit',
      'b:2:enter',
      'a:1:exit',
      'a:2:enter',
      'a:2:exit',
      'b:2:exit',
    ]);

    expect(verifyA).toHaveBeenCalledTimes(2);
    expect(verifyA.mock.calls.map((args) => args[0].cycle)).toEqual([1, 2]);
    expect(verifyB).toHaveBeenCalledTimes(2);
    expect(verifyB.mock.calls.map((args) => args[0].cycle)).toEqual([1, 2]);
    expect(initial.lockAcquisitionCount(keyA)).toBe(2);
    expect(initial.lockAcquisitionCount(keyB)).toBe(2);

    const historyA = await initial.store.list(keyA);
    const historyB = await initial.store.list(keyB);

    expect(historyA).toEqual([
      {
        runId: RUN_ID,
        nodeId: nodeA.id,
        nodeConfig: { ...nodeA.config },
        dependsOn: [...nodeA.dependsOn],
        cycle: 1,
        scope: nodeA.config.scope,
        outcome: 'unresolved',
        evidenceRefs: ['evidence/node-a/cycle-1/unresolved'],
      },
      {
        runId: RUN_ID,
        nodeId: nodeA.id,
        nodeConfig: { ...nodeA.config },
        dependsOn: [...nodeA.dependsOn],
        cycle: 2,
        scope: nodeA.config.scope,
        outcome: 'resolved',
        evidenceRefs: ['evidence/node-a/cycle-2/resolved'],
      },
    ]);
    expect(historyB).toEqual([
      {
        runId: RUN_ID,
        nodeId: nodeB.id,
        nodeConfig: { ...nodeB.config },
        dependsOn: [...nodeB.dependsOn],
        cycle: 1,
        scope: nodeB.config.scope,
        outcome: 'unresolved',
        evidenceRefs: ['evidence/node-b/cycle-1/unresolved'],
      },
      {
        runId: RUN_ID,
        nodeId: nodeB.id,
        nodeConfig: { ...nodeB.config },
        dependsOn: [...nodeB.dependsOn],
        cycle: 2,
        scope: nodeB.config.scope,
        outcome: 'unresolved',
        evidenceRefs: ['evidence/node-b/cycle-2/unresolved'],
      },
    ]);

    // Reconstruct a fresh keyed store from plain JSON records and replay in reverse order.
    const plainRecords = initial.exportPlainRecords();
    const reconstructed = reconstructStoreFromPlainRecords(plainRecords);

    const replayVerifyB = vi.fn();
    const replayVerifyA = vi.fn();
    expect(
      await executeRemediationCycles(
        { runId: RUN_ID, node: nodeB, verificationCap: 2 },
        { store: reconstructed.store, verify: replayVerifyB },
      ),
    ).toEqual({ outcome: 'incomplete', cycles: 2 });
    expect(
      await executeRemediationCycles(
        { runId: RUN_ID, node: nodeA },
        { store: reconstructed.store, verify: replayVerifyA },
      ),
    ).toEqual({ outcome: 'resolved', cycles: 2 });
    expect(replayVerifyB).not.toHaveBeenCalled();
    expect(replayVerifyA).not.toHaveBeenCalled();

    // Transplant a raw sibling record from A into B's bucket: rejected before verification.
    const [firstA] = historyA;
    const [firstB] = historyB;
    if (!firstA || !firstB) throw new Error('missing cycle fixture');

    const rawTransplantB = createKeyedMemoryStore();
    rawTransplantB.placeRawRecord(keyB, firstA);
    const verifyTransplantB = vi.fn();
    await expect(
      executeRemediationCycles(
        { runId: RUN_ID, node: nodeB, verificationCap: 2 },
        { store: rawTransplantB.store, verify: verifyTransplantB },
      ),
    ).rejects.toThrow('Invalid cycle history');
    expect(verifyTransplantB).not.toHaveBeenCalled();
    expect(await rawTransplantB.store.list(keyB)).toEqual([firstA]);

    // Transplant a sibling record from B into A's bucket with nodeId rewritten: still rejected before verification.
    const rewrittenFromB: CycleRecord = { ...structuredClone(firstB), nodeId: nodeA.id };
    const rewrittenTransplantA = createKeyedMemoryStore();
    rewrittenTransplantA.placeRawRecord(keyA, rewrittenFromB);
    const verifyTransplantA = vi.fn();
    await expect(
      executeRemediationCycles(
        { runId: RUN_ID, node: nodeA },
        { store: rewrittenTransplantA.store, verify: verifyTransplantA },
      ),
    ).rejects.toThrow('Invalid cycle history');
    expect(verifyTransplantA).not.toHaveBeenCalled();
    expect(await rewrittenTransplantA.store.list(keyA)).toEqual([rewrittenFromB]);
  });
});
