import { describe, expect, it, vi } from 'vitest';
import {
  executeRemediationCycles,
  type CycleInput,
  type CycleRecord,
  type CycleStore,
} from '../src/remediation-cycles.js';

const node = {
  id: 'review',
  type: 're_review',
  dependsOn: ['start'],
  config: { maxIterations: 3, scope: 'changed_files', timeoutMs: 1000, maxCostMicrousd: 100 },
} as const;

const base = { runId: 'run-alpha', node };

interface KeyRef {
  runId: string;
  nodeId: string;
}

function createMutatingStore(initial: CycleRecord[] = []) {
  const records = structuredClone(initial);
  const lockKeys: KeyRef[] = [];
  const listKeys: KeyRef[] = [];
  const listSnapshots: KeyRef[] = [];
  let sharedKey: KeyRef | undefined;
  let tail = Promise.resolve();

  const store: CycleStore = {
    async withLock(key, operation) {
      lockKeys.push(key);
      sharedKey = key;
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      // Mutate the key handed to withLock before the callback runs.
      key.runId = 'mutated-in-with-lock';
      key.nodeId = 'mutated-node-in-with-lock';
      try {
        return await operation();
      } finally {
        release();
      }
    },
    async list(key) {
      listKeys.push(key);
      listSnapshots.push({ runId: key.runId, nodeId: key.nodeId });
      await Promise.resolve();
      // Mutate both the list key and any earlier captured key while awaiting list.
      key.runId = 'mutated-in-list';
      key.nodeId = 'mutated-node-in-list';
      if (sharedKey) {
        sharedKey.runId = 'mutated-shared-in-list';
        sharedKey.nodeId = 'mutated-shared-node-in-list';
      }
      return structuredClone(
        records.filter(
          (record) =>
            record.runId === listSnapshots.at(-1)?.runId &&
            record.nodeId === listSnapshots.at(-1)?.nodeId,
        ),
      );
    },
    async append(record) {
      records.push(structuredClone(record));
    },
  };

  return { store, records, lockKeys, listKeys, listSnapshots };
}

describe('remediation cycle binding and snapshot isolation', () => {
  it('passes independent key copies and preserves the original run and node across store mutations', async () => {
    const { store, records, lockKeys, listKeys, listSnapshots } = createMutatingStore();
    const seenVerifyRunIds: string[] = [];
    const seenVerifyNodeIds: string[] = [];
    const verify = vi.fn(async ({ runId, node: verifyNode, cycle }) => {
      seenVerifyRunIds.push(runId);
      seenVerifyNodeIds.push(verifyNode.id);
      return {
        outcome: cycle === 2 ? ('resolved' as const) : ('unresolved' as const),
        evidenceRefs: [`evidence/${cycle}`],
      };
    });

    const result = await executeRemediationCycles(
      { ...base, verificationCap: 2 },
      { store, verify },
    );

    expect(result).toEqual({ outcome: 'resolved', cycles: 2 });
    expect(lockKeys).toHaveLength(1);
    expect(listKeys).toHaveLength(1);
    expect(listKeys[0]).not.toBe(lockKeys[0]);
    expect(listSnapshots).toEqual([{ runId: 'run-alpha', nodeId: 'review' }]);
    expect(seenVerifyRunIds).toEqual(['run-alpha', 'run-alpha']);
    expect(seenVerifyNodeIds).toEqual(['review', 'review']);
    expect(records).toHaveLength(2);
    expect(records.map((r) => [r.runId, r.nodeId, r.cycle, r.outcome, r.evidenceRefs])).toEqual([
      ['run-alpha', 'review', 1, 'unresolved', ['evidence/1']],
      ['run-alpha', 'review', 2, 'resolved', ['evidence/2']],
    ]);

    // Replaying after resolution returns immediately without calling verify again.
    const replayVerify = vi.fn();
    expect(await executeRemediationCycles(base, { store, verify: replayVerify })).toEqual({
      outcome: 'resolved',
      cycles: 2,
    });
    expect(replayVerify).not.toHaveBeenCalled();
  });

  it('stops at the effective cap and never writes past it when store mutates keys', async () => {
    const { store, records, listSnapshots } = createMutatingStore();
    const verify = vi.fn(async ({ cycle }: { cycle: number }) => ({
      outcome: 'unresolved' as const,
      evidenceRefs: [`evidence/${cycle}`],
    }));

    expect(
      await executeRemediationCycles({ ...base, verificationCap: 2 }, { store, verify }),
    ).toEqual({ outcome: 'incomplete', cycles: 2 });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(records).toHaveLength(2);
    expect(records.map((r) => [r.runId, r.nodeId, r.cycle])).toEqual([
      ['run-alpha', 'review', 1],
      ['run-alpha', 'review', 2],
    ]);
    expect(listSnapshots).toEqual([{ runId: 'run-alpha', nodeId: 'review' }]);

    // Replaying at the cap returns incomplete without calling verify again.
    const replayVerify = vi.fn();
    expect(
      await executeRemediationCycles(
        { ...base, verificationCap: 2 },
        { store, verify: replayVerify },
      ),
    ).toEqual({ outcome: 'incomplete', cycles: 2 });
    expect(replayVerify).not.toHaveBeenCalled();
  });

  it('keeps concurrent runs isolated when a fake store reuses and mutates supplied keys', async () => {
    const { store, records, listSnapshots } = createMutatingStore();
    const verify = vi.fn(async ({ runId, cycle }: { runId: string; cycle: number }) => ({
      outcome: 'resolved' as const,
      evidenceRefs: [`${runId}/proof/${cycle}`],
    }));

    const [first, second] = await Promise.all([
      executeRemediationCycles({ runId: 'run-one', node }, { store, verify }),
      executeRemediationCycles({ runId: 'run-two', node }, { store, verify }),
    ]);

    expect(first).toEqual({ outcome: 'resolved', cycles: 1 });
    expect(second).toEqual({ outcome: 'resolved', cycles: 1 });
    expect(listSnapshots).toEqual([
      { runId: 'run-one', nodeId: 'review' },
      { runId: 'run-two', nodeId: 'review' },
    ]);
    expect(records).toHaveLength(2);
    expect(records.map((r) => [r.runId, r.nodeId, r.cycle, r.evidenceRefs])).toEqual([
      ['run-one', 'review', 1, ['run-one/proof/1']],
      ['run-two', 'review', 1, ['run-two/proof/1']],
    ]);
  });

  it('records owned copies when verifier evidence references or outcome change between reads', async () => {
    const { store, records } = createMutatingStore();
    let outcomeReads = 0;
    let refsReads = 0;
    let elementReads = 0;

    const unstableResult = {
      get outcome(): 'resolved' | 'unresolved' {
        outcomeReads += 1;
        return outcomeReads === 1 ? 'resolved' : 'unresolved';
      },
      get evidenceRefs(): string[] {
        refsReads += 1;
        if (refsReads > 1) return [''];
        const refs: string[] = [];
        Object.defineProperty(refs, 0, {
          enumerable: true,
          get() {
            elementReads += 1;
            return elementReads === 1 ? 'proof/stable' : 'proof/tampered';
          },
        });
        return refs;
      },
    };

    const verify = vi.fn(async () => unstableResult);
    const result = await executeRemediationCycles(base, { store, verify });

    expect(result).toEqual({ outcome: 'resolved', cycles: 1 });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(outcomeReads).toBe(1);
    expect(refsReads).toBe(1);
    expect(elementReads).toBe(1);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      runId: 'run-alpha',
      nodeId: 'review',
      cycle: 1,
      outcome: 'resolved',
      evidenceRefs: ['proof/stable'],
    });
  });

  it('interprets replayed history from validated owned copies even if getters flip on second read', async () => {
    let outcomeReads = 0;
    let refsReads = 0;
    const unstableRecord: CycleRecord = {
      runId: 'run-alpha',
      nodeId: 'review',
      nodeConfig: { ...node.config },
      dependsOn: [...node.dependsOn],
      cycle: 1,
      scope: node.config.scope,
      get outcome(): 'resolved' | 'unresolved' {
        outcomeReads += 1;
        return outcomeReads === 1 ? 'resolved' : 'unresolved';
      },
      get evidenceRefs(): string[] {
        refsReads += 1;
        return refsReads === 1 ? ['proof/1'] : [''];
      },
    };

    const store: CycleStore = {
      async withLock(_key, operation) {
        return operation();
      },
      async list() {
        return [unstableRecord];
      },
      async append() {
        throw new Error('append must not be called on resolved replay');
      },
    };

    const verify = vi.fn();
    expect(await executeRemediationCycles(base, { store, verify })).toEqual({
      outcome: 'resolved',
      cycles: 1,
    });
    expect(verify).not.toHaveBeenCalled();
    expect(outcomeReads).toBe(1);
    expect(refsReads).toBe(1);
  });

  it('captures the original cancellation signal and ignores later replacement on input', async () => {
    const controller = new AbortController();
    const { store, records } = createMutatingStore();
    const input: CycleInput = { ...base, signal: controller.signal };

    const verify = vi.fn(async ({ cycle }: { cycle: number }) => {
      // Delete input.signal and abort the original signal.
      delete input.signal;
      controller.abort(new Error('original aborted'));
      return { outcome: 'unresolved' as const, evidenceRefs: [`evidence/${cycle}`] };
    });

    await expect(executeRemediationCycles(input, { store, verify })).rejects.toThrow(
      'original aborted',
    );
    expect(verify).toHaveBeenCalledTimes(1);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      runId: 'run-alpha',
      nodeId: 'review',
      cycle: 1,
      outcome: 'unresolved',
      evidenceRefs: ['evidence/1'],
    });

    // Replay resumes from cycle 2 under the original run and node.
    const replayVerify = vi.fn(async ({ cycle }: { cycle: number }) => ({
      outcome: 'resolved' as const,
      evidenceRefs: [`proof/${cycle}`],
    }));
    expect(await executeRemediationCycles(base, { store, verify: replayVerify })).toEqual({
      outcome: 'resolved',
      cycles: 2,
    });
    expect(replayVerify.mock.calls.map((args) => args[0].cycle)).toEqual([2]);
  });

  it('preserves commit recovery when acknowledgement is lost after append under a mutating store', async () => {
    const { store, records } = createMutatingStore();
    const append = store.append.bind(store);
    store.append = vi
      .fn()
      .mockImplementationOnce(async (record) => {
        await append(record);
        throw new Error('lost acknowledgement');
      })
      .mockImplementation(append);

    const firstVerify = vi.fn(async () => ({
      outcome: 'unresolved' as const,
      evidenceRefs: ['evidence/1'],
    }));
    await expect(executeRemediationCycles(base, { store, verify: firstVerify })).rejects.toThrow(
      'lost acknowledgement',
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      runId: 'run-alpha',
      nodeId: 'review',
      cycle: 1,
      outcome: 'unresolved',
      evidenceRefs: ['evidence/1'],
    });

    const replayVerify = vi.fn(async ({ cycle }: { cycle: number }) => ({
      outcome: 'resolved' as const,
      evidenceRefs: [`proof/${cycle}`],
    }));
    expect(await executeRemediationCycles(base, { store, verify: replayVerify })).toEqual({
      outcome: 'resolved',
      cycles: 2,
    });
    expect(replayVerify.mock.calls.map((args) => args[0].cycle)).toEqual([2]);
    expect(records.map((r) => r.cycle)).toEqual([1, 2]);
  });
});
