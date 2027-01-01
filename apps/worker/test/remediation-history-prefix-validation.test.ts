import { describe, expect, it, vi } from 'vitest';
import {
  executeRemediationCycles,
  type CycleRecord,
  type CycleStore,
} from '../src/remediation-cycles.js';

const node = {
  id: 'review',
  type: 're_review',
  dependsOn: ['start', 'patch'],
  config: { maxIterations: 3, scope: 'changed_files', timeoutMs: 1000, maxCostMicrousd: 100 },
} as const;
const base = { runId: 'run-prefix', node };

function resolvedHistory(length: number): CycleRecord[] {
  return Array.from({ length }, (_, index) => ({
    runId: base.runId,
    nodeId: node.id,
    nodeConfig: { ...node.config },
    dependsOn: [...node.dependsOn],
    cycle: index + 1,
    scope: node.config.scope,
    outcome: index === length - 1 ? ('resolved' as const) : ('unresolved' as const),
    evidenceRefs: [`proof/${index + 1}`],
  }));
}

function storeWith(records: CycleRecord[]) {
  let current = structuredClone(records);
  let tail = Promise.resolve();
  let entries = 0;
  const store: CycleStore = {
    async withLock(_key, operation) {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      entries += 1;
      try {
        return await operation();
      } finally {
        release();
      }
    },
    async list() {
      return structuredClone(current);
    },
    async append(record) {
      current.push(structuredClone(record));
    },
  };
  return {
    store,
    get records() {
      return current;
    },
    replace(next: CycleRecord[]) {
      current = structuredClone(next);
    },
    get lockEntries() {
      return entries;
    },
  };
}

function corrupt(record: CycleRecord, kind: string): CycleRecord {
  switch (kind) {
    case 'dependency order':
      return { ...record, dependsOn: ['patch', 'start'] };
    case 'timeout':
      return { ...record, nodeConfig: { ...record.nodeConfig, timeoutMs: 1001 } };
    case 'cost':
      return { ...record, nodeConfig: { ...record.nodeConfig, maxCostMicrousd: 101 } };
    case 'scope':
      return {
        ...record,
        scope: 'affected_agents' as CycleRecord['scope'],
        nodeConfig: { ...record.nodeConfig, scope: 'affected_agents' as CycleRecord['scope'] },
      };
    case 'cycle identity':
      return { ...record, cycle: record.cycle + 1 };
    case 'sparse evidence': {
      const evidenceRefs = new Array<string>(1);
      return { ...record, evidenceRefs };
    }
    default:
      throw new Error(`unknown corruption: ${kind}`);
  }
}

describe('remediation stored history prefix validation', () => {
  it.each([2, 3])(
    'rejects each malformed earlier row in a resolved %i-cycle prefix and releases the lock',
    async (length) => {
      const valid = resolvedHistory(length);
      const corruptions = [
        'dependency order',
        'timeout',
        'cost',
        'scope',
        'cycle identity',
        'sparse evidence',
      ];

      for (let position = 0; position < length - 1; position += 1) {
        for (const kind of corruptions) {
          const damaged = structuredClone(valid);
          const row = damaged[position];
          if (!row) throw new Error(`missing row ${position}`);
          damaged[position] = corrupt(row, kind);
          const memory = storeWith(damaged);
          const verify = vi.fn(async () => ({ outcome: 'unresolved' as const, evidenceRefs: [] }));

          await expect(
            executeRemediationCycles(base, { store: memory.store, verify }),
          ).rejects.toThrow('Invalid cycle history');
          expect(verify, `${kind} at row ${position + 1}: verifier`).not.toHaveBeenCalled();
          expect(memory.records).toEqual(damaged);

          memory.replace(valid);
          const replayVerify = vi.fn();
          expect(
            await executeRemediationCycles(base, { store: memory.store, verify: replayVerify }),
          ).toEqual({
            outcome: 'resolved',
            cycles: length,
          });
          expect(
            replayVerify,
            `${kind} at row ${position + 1}: restored replay`,
          ).not.toHaveBeenCalled();
          expect(memory.lockEntries, `${kind} at row ${position + 1}: lock reacquired`).toBe(2);
        }
      }
    },
  );

  it('continues a valid unresolved prefix with exactly one new verification', async () => {
    const prefix = resolvedHistory(2).map((record) => ({
      ...record,
      outcome: 'unresolved' as const,
    }));
    const memory = storeWith(prefix);
    const verify = vi.fn(async ({ cycle }: { cycle: number }) => ({
      outcome: 'resolved' as const,
      evidenceRefs: [`new-proof/${cycle}`],
    }));

    expect(await executeRemediationCycles(base, { store: memory.store, verify })).toEqual({
      outcome: 'resolved',
      cycles: 3,
    });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify.mock.calls[0]?.[0].cycle).toBe(3);
    expect(memory.records.map(({ cycle, outcome }) => [cycle, outcome])).toEqual([
      [1, 'unresolved'],
      [2, 'unresolved'],
      [3, 'resolved'],
    ]);
    expect(memory.lockEntries).toBe(1);
  });
});
