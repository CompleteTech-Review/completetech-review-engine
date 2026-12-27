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
function memory(initial: CycleRecord[] = []) {
  const records = structuredClone(initial);
  let tail = Promise.resolve();
  const store: CycleStore = {
    async withLock(_key, fn) {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await fn();
      } finally {
        release();
      }
    },
    async list() {
      return structuredClone(records);
    },
    async append(record) {
      records.push(structuredClone(record));
    },
  };
  return { store, records };
}
const unresolved = () =>
  Promise.resolve({ outcome: 'unresolved' as const, evidenceRefs: ['evidence'] });

describe('bounded remediation cycles', () => {
  it.each([1, 2, 3])('records each unresolved cycle at limit %i', async (maxIterations) => {
    const { store, records } = memory();
    const verify = vi.fn(unresolved);
    const result = await executeRemediationCycles(
      { ...base, node: { ...node, config: { ...node.config, maxIterations } } },
      { store, verify },
    );
    expect(result).toEqual({ outcome: 'incomplete', cycles: maxIterations });
    expect(records.map((r) => r.cycle)).toEqual(
      Array.from({ length: maxIterations }, (_, i) => i + 1),
    );
    expect(records[0]).toMatchObject({
      runId: 'run',
      nodeId: 'review',
      scope: 'changed_files',
      outcome: 'unresolved',
      evidenceRefs: ['evidence'],
    });
    expect(verify).toHaveBeenCalledTimes(maxIterations);
  });
  it('honors a tighter trusted cap and stops on resolution', async () => {
    const first = memory();
    expect(
      await executeRemediationCycles(
        { ...base, verificationCap: 2 },
        { store: first.store, verify: unresolved },
      ),
    ).toEqual({ outcome: 'incomplete', cycles: 2 });
    const second = memory();
    const verify = vi.fn().mockResolvedValueOnce({ outcome: 'resolved', evidenceRefs: ['proof'] });
    expect(await executeRemediationCycles(base, { store: second.store, verify })).toEqual({
      outcome: 'resolved',
      cycles: 1,
    });
    expect(verify).toHaveBeenCalledTimes(1);
  });
  it('does not advance on verification or recording failure and resumes after a committed cycle', async () => {
    const mem = memory();
    const verify = vi
      .fn()
      .mockRejectedValueOnce(new Error('verification failed'))
      .mockResolvedValue({ outcome: 'unresolved', evidenceRefs: [] });
    await expect(executeRemediationCycles(base, { store: mem.store, verify })).rejects.toThrow(
      'verification failed',
    );
    expect(mem.records).toHaveLength(0);
    const append = mem.store.append.bind(mem.store);
    mem.store.append = vi
      .fn()
      .mockImplementationOnce(async (record) => {
        await append(record);
        throw new Error('lost acknowledgement');
      })
      .mockImplementation(append);
    await expect(executeRemediationCycles(base, { store: mem.store, verify })).rejects.toThrow(
      'lost acknowledgement',
    );
    expect(mem.records).toHaveLength(1);
    expect(await executeRemediationCycles(base, { store: mem.store, verify })).toEqual({
      outcome: 'incomplete',
      cycles: 3,
    });
    expect(verify.mock.calls.map((args) => args[0].cycle)).toEqual([1, 1, 2, 3]);
  });
  it('stops on cancellation before more work and replays the committed cycle', async () => {
    const mem = memory();
    const controller = new AbortController();
    const verify = vi.fn(async () => {
      controller.abort();
      return { outcome: 'unresolved' as const, evidenceRefs: [] };
    });
    await expect(
      executeRemediationCycles(
        { ...base, signal: controller.signal },
        { store: mem.store, verify },
      ),
    ).rejects.toBeDefined();
    expect(mem.records).toHaveLength(1);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(await executeRemediationCycles(base, { store: mem.store, verify: unresolved })).toEqual({
      outcome: 'incomplete',
      cycles: 3,
    });
  });
  it('rejects gaps, duplicates, mismatches and records after resolution before verification', async () => {
    const source = memory();
    await executeRemediationCycles(
      { ...base, verificationCap: 2 },
      { store: source.store, verify: unresolved },
    );
    const [one, two] = source.records;
    if (!one || !two) throw new Error('missing fixture');
    const bad = [
      [two],
      [one, one],
      [{ ...one, runId: 'other' }],
      [{ ...one, scope: 'affected_agents' as const }],
      [{ ...one, outcome: 'resolved' as const }, two],
      [{ ...one, evidenceRefs: [''] }],
      [{ ...one, nodeConfig: { ...one.nodeConfig, maxIterations: 2 } }],
    ];
    for (const history of bad) {
      const mem = memory(history);
      const verify = vi.fn(unresolved);
      await expect(executeRemediationCycles(base, { store: mem.store, verify })).rejects.toThrow();
      expect(verify).not.toHaveBeenCalled();
      expect(mem.records).toEqual(history);
    }
  });
  it('serializes concurrent calls and reuses resolved history', async () => {
    const mem = memory();
    const verify = vi.fn(async () => ({ outcome: 'resolved' as const, evidenceRefs: ['proof'] }));
    const results = await Promise.all([
      executeRemediationCycles(base, { store: mem.store, verify }),
      executeRemediationCycles(base, { store: mem.store, verify }),
    ]);
    expect(results).toEqual([
      { outcome: 'resolved', cycles: 1 },
      { outcome: 'resolved', cycles: 1 },
    ]);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(mem.records).toHaveLength(1);
  });
  it('rejects sparse evidence in verification results and stored history', async () => {
    const fresh = memory();
    const sparse = new Array<string>(1);
    await expect(
      executeRemediationCycles(base, {
        store: fresh.store,
        verify: async () => ({ outcome: 'resolved', evidenceRefs: sparse }),
      }),
    ).rejects.toThrow('Invalid verification result');
    expect(fresh.records).toHaveLength(0);

    const source = memory();
    await executeRemediationCycles(
      { ...base, verificationCap: 1 },
      { store: source.store, verify: unresolved },
    );
    const record = source.records[0];
    if (!record) throw new Error('missing fixture');
    const stored = memory([{ ...record, evidenceRefs: sparse }]);
    const verify = vi.fn(unresolved);
    await expect(executeRemediationCycles(base, { store: stored.store, verify })).rejects.toThrow(
      'Invalid cycle history',
    );
    expect(verify).not.toHaveBeenCalled();
  });
  it('stops according to the outcome recorded when the verifier result changes during append', async () => {
    const mem = memory();
    const result: { outcome: 'resolved' | 'unresolved'; evidenceRefs: string[] } = {
      outcome: 'resolved',
      evidenceRefs: ['proof'],
    };
    const append = mem.store.append.bind(mem.store);
    mem.store.append = async (record) => {
      await append(record);
      result.outcome = 'unresolved';
    };
    const verify = vi.fn(async () => result);
    expect(await executeRemediationCycles(base, { store: mem.store, verify })).toEqual({
      outcome: 'resolved',
      cycles: 1,
    });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(mem.records).toHaveLength(1);
    expect(mem.records[0]?.outcome).toBe('resolved');
    expect(await executeRemediationCycles(base, { store: mem.store, verify })).toEqual({
      outcome: 'resolved',
      cycles: 1,
    });
  });
  it('rejects invalid caps, nodes, and verification results', async () => {
    for (const input of [
      { ...base, verificationCap: 0 },
      { ...base, verificationCap: 1.5 },
      { ...base, node: { ...node, config: { ...node.config, maxIterations: 4 } } },
    ]) {
      const mem = memory();
      const verify = vi.fn(unresolved);
      await expect(executeRemediationCycles(input, { store: mem.store, verify })).rejects.toThrow();
      expect(verify).not.toHaveBeenCalled();
      expect(mem.records).toHaveLength(0);
    }
    const mem = memory();
    await expect(
      executeRemediationCycles(base, {
        store: mem.store,
        verify: async () => ({ outcome: 'resolved', evidenceRefs: [''] }),
      }),
    ).rejects.toThrow();
    expect(mem.records).toHaveLength(0);
  });
});
