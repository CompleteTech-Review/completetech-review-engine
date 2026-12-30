import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

type AppendFailure = 'before-commit' | 'after-commit';

async function openFileStore(
  path: string,
  bytes?: string,
  failure?: { point: AppendFailure },
): Promise<{ store: CycleStore; bytes: () => Promise<string> }> {
  let records: CycleRecord[] = bytes === undefined ? [] : JSON.parse(bytes);
  let tail = Promise.resolve();
  const store: CycleStore = {
    async withLock(_key, operation) {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
    async list() {
      return structuredClone(records);
    },
    async append(record) {
      if (failure?.point === 'before-commit') {
        failure = undefined;
        throw new Error('append failed before commit');
      }
      const next = [...records, structuredClone(record)];
      await writeFile(path, JSON.stringify(next), 'utf8');
      records = next;
      if (failure?.point === 'after-commit') {
        failure = undefined;
        throw new Error('append acknowledgement lost after commit');
      }
    },
  };
  if (bytes === undefined) await writeFile(path, '[]', 'utf8');
  return { store, bytes: () => readFile(path, 'utf8') };
}

async function withFileStore(run: (path: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'ctr-remediation-recovery-'));
  try {
    await run(join(directory, 'cycles.json'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const unresolved = () =>
  Promise.resolve({ outcome: 'unresolved' as const, evidenceRefs: ['evidence/a', 'evidence/b'] });

describe('remediation commit recovery across store restart', () => {
  it('does not repeat a committed unresolved cycle and resumes within the tighter cap', async () => {
    await withFileStore(async (path) => {
      const first = await openFileStore(path, undefined, { point: 'after-commit' });
      const firstVerify = vi.fn(unresolved);
      await expect(
        executeRemediationCycles(base, { store: first.store, verify: firstVerify }),
      ).rejects.toThrow('append acknowledgement lost after commit');
      expect(firstVerify).toHaveBeenCalledTimes(1);

      const restoredBytes = await first.bytes();
      const restored = await openFileStore(path, restoredBytes);
      const cycles: number[] = [];
      const verify = vi.fn(async ({ cycle }: { cycle: number }) => {
        cycles.push(cycle);
        return { outcome: 'unresolved' as const, evidenceRefs: ['evidence/a', 'evidence/b'] };
      });
      expect(
        await executeRemediationCycles(
          { ...base, verificationCap: 2 },
          { store: restored.store, verify },
        ),
      ).toEqual({ outcome: 'incomplete', cycles: 2 });
      expect(cycles).toEqual([2]);

      const finalRestore = await openFileStore(path, await restored.bytes());
      const finalRecords = await finalRestore.store.list({ runId: 'run', nodeId: 'review' });
      expect(finalRecords.map((record) => record.cycle)).toEqual([1, 2]);
      expect(finalRecords[0]?.evidenceRefs).toEqual(['evidence/a', 'evidence/b']);
      expect(finalRecords[1]?.evidenceRefs).toEqual(['evidence/a', 'evidence/b']);
    });
  });

  it('returns an already committed resolution after restart without verifying again', async () => {
    await withFileStore(async (path) => {
      const first = await openFileStore(path, undefined, { point: 'after-commit' });
      const verify = vi.fn(async () => ({
        outcome: 'resolved' as const,
        evidenceRefs: ['proof/1'],
      }));
      await expect(executeRemediationCycles(base, { store: first.store, verify })).rejects.toThrow(
        'append acknowledgement lost after commit',
      );

      const restored = await openFileStore(path, await first.bytes());
      const replayVerify = vi.fn(unresolved);
      expect(
        await executeRemediationCycles(base, { store: restored.store, verify: replayVerify }),
      ).toEqual({
        outcome: 'resolved',
        cycles: 1,
      });
      expect(replayVerify).not.toHaveBeenCalled();
      expect(await restored.store.list({ runId: 'run', nodeId: 'review' })).toMatchObject([
        { cycle: 1, outcome: 'resolved', evidenceRefs: ['proof/1'] },
      ]);
    });
  });

  it('does not advance on a pre-commit failure and does not repeat the final allowed commit', async () => {
    await withFileStore(async (path) => {
      const before = await openFileStore(path, undefined, { point: 'before-commit' });
      const firstVerify = vi.fn(unresolved);
      await expect(
        executeRemediationCycles(base, { store: before.store, verify: firstVerify }),
      ).rejects.toThrow('append failed before commit');
      expect(await before.bytes()).toBe('[]');

      const restarted = await openFileStore(path, await before.bytes());
      const secondVerify = vi.fn(unresolved);
      expect(
        await executeRemediationCycles(
          { ...base, verificationCap: 1 },
          { store: restarted.store, verify: secondVerify },
        ),
      ).toEqual({ outcome: 'incomplete', cycles: 1 });
      expect(secondVerify).toHaveBeenCalledTimes(1);

      const last = await openFileStore(path, await restarted.bytes(), { point: 'after-commit' });
      const lastCycles: number[] = [];
      const lastVerify = vi.fn(async ({ cycle }: { cycle: number }) => {
        lastCycles.push(cycle);
        return { outcome: 'unresolved' as const, evidenceRefs: ['evidence/a', 'evidence/b'] };
      });
      await expect(
        executeRemediationCycles(
          { ...base, verificationCap: 2 },
          { store: last.store, verify: lastVerify },
        ),
      ).rejects.toThrow('append acknowledgement lost after commit');
      expect(lastCycles).toEqual([2]);

      const finalRestore = await openFileStore(path, await last.bytes());
      const replayVerify = vi.fn(unresolved);
      expect(
        await executeRemediationCycles(
          { ...base, verificationCap: 2 },
          { store: finalRestore.store, verify: replayVerify },
        ),
      ).toEqual({ outcome: 'incomplete', cycles: 2 });
      expect(replayVerify).not.toHaveBeenCalled();
      expect(
        (await finalRestore.store.list({ runId: 'run', nodeId: 'review' })).map((r) => r.cycle),
      ).toEqual([1, 2]);
    });
  });

  it('rejects inconsistent restored node binding before verification', async () => {
    await withFileStore(async (path) => {
      const record: CycleRecord = {
        runId: 'run',
        nodeId: 'review',
        nodeConfig: { ...node.config, maxIterations: 2 },
        dependsOn: [...node.dependsOn],
        cycle: 1,
        scope: node.config.scope,
        outcome: 'unresolved',
        evidenceRefs: ['evidence/restored'],
      };
      const restored = await openFileStore(path, JSON.stringify([record]));
      const verify = vi.fn(unresolved);
      await expect(
        executeRemediationCycles(base, { store: restored.store, verify }),
      ).rejects.toThrow('Invalid cycle history');
      expect(verify).not.toHaveBeenCalled();
    });
  });
});
