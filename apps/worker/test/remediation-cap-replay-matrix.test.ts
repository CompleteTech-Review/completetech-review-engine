import { describe, expect, it, vi } from 'vitest';
import {
  executeRemediationCycles,
  type CycleRecord,
  type CycleStore,
} from '../src/remediation-cycles.js';

const baseConfig = {
  scope: 'changed_files',
  timeoutMs: 1000,
  maxCostMicrousd: 100,
} as const;

function makeNode(maxIterations: number) {
  return {
    id: 'review',
    type: 're_review' as const,
    dependsOn: ['start'],
    config: { ...baseConfig, maxIterations },
  };
}

function createLockedStore(initial: readonly CycleRecord[] = []) {
  const records = structuredClone(initial) as CycleRecord[];
  const appended: CycleRecord[] = [];
  const events: string[] = [];
  let tail = Promise.resolve();
  let inLock = 0;
  let maxConcurrentInLock = 0;

  const store: CycleStore = {
    async withLock(key, operation) {
      events.push(`lock:${key.runId}:${key.nodeId}`);
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      inLock += 1;
      maxConcurrentInLock = Math.max(maxConcurrentInLock, inLock);
      try {
        return await operation();
      } finally {
        inLock -= 1;
        release();
      }
    },
    async list(key) {
      events.push(`list:${key.runId}:${key.nodeId}`);
      return structuredClone(records);
    },
    async append(record) {
      events.push(`append:${record.cycle}:${record.outcome}`);
      const copy = structuredClone(record);
      records.push(copy);
      appended.push(structuredClone(copy));
    },
  };

  return {
    store,
    records,
    appended,
    events,
    getMaxConcurrentInLock: () => maxConcurrentInLock,
  };
}

function makeVerifier(resolveAt?: number) {
  const verifiedCycles: number[] = [];
  const verify = vi.fn(async ({ cycle }: { cycle: number }) => {
    verifiedCycles.push(cycle);
    const outcome = resolveAt === cycle ? ('resolved' as const) : ('unresolved' as const);
    return {
      outcome,
      evidenceRefs: [`evidence/${outcome}/cycle-${cycle}`],
    };
  });
  return { verify, verifiedCycles };
}

function makeRecord(
  maxIterations: number,
  cycle: number,
  outcome: 'resolved' | 'unresolved',
): CycleRecord {
  const node = makeNode(maxIterations);
  return {
    runId: 'run-cap-matrix',
    nodeId: node.id,
    nodeConfig: { ...node.config },
    dependsOn: [...node.dependsOn],
    cycle,
    scope: node.config.scope,
    outcome,
    evidenceRefs: [`evidence/${outcome}/cycle-${cycle}`],
  };
}

interface LimitCase {
  label: string;
  maxIterations: 1 | 2 | 3;
  verificationCap?: number;
  expectedLimit: number;
}

const limitMatrix: readonly LimitCase[] = [
  { label: 'max=1, cap=undefined', maxIterations: 1, expectedLimit: 1 },
  { label: 'max=1, cap=1', maxIterations: 1, verificationCap: 1, expectedLimit: 1 },
  { label: 'max=1, cap=2 (looser)', maxIterations: 1, verificationCap: 2, expectedLimit: 1 },
  { label: 'max=1, cap=4 (looser)', maxIterations: 1, verificationCap: 4, expectedLimit: 1 },
  { label: 'max=2, cap=undefined', maxIterations: 2, expectedLimit: 2 },
  { label: 'max=2, cap=1 (tighter)', maxIterations: 2, verificationCap: 1, expectedLimit: 1 },
  { label: 'max=2, cap=2 (equal)', maxIterations: 2, verificationCap: 2, expectedLimit: 2 },
  { label: 'max=2, cap=3 (looser)', maxIterations: 2, verificationCap: 3, expectedLimit: 2 },
  { label: 'max=3, cap=undefined', maxIterations: 3, expectedLimit: 3 },
  { label: 'max=3, cap=1 (tighter)', maxIterations: 3, verificationCap: 1, expectedLimit: 1 },
  { label: 'max=3, cap=2 (tighter)', maxIterations: 3, verificationCap: 2, expectedLimit: 2 },
  { label: 'max=3, cap=3 (equal)', maxIterations: 3, verificationCap: 3, expectedLimit: 3 },
  { label: 'max=3, cap=5 (looser)', maxIterations: 3, verificationCap: 5, expectedLimit: 3 },
];

describe('remediation cap and replay matrix', () => {
  it.each(limitMatrix)(
    'matches uninterrupted exhausted execution across every feasible prefix ($label)',
    async ({ maxIterations, verificationCap, expectedLimit }) => {
      const node = makeNode(maxIterations);
      const input = {
        runId: 'run-cap-matrix',
        node,
        ...(verificationCap === undefined ? {} : { verificationCap }),
      };

      const baselineStore = createLockedStore();
      const baselineVerifier = makeVerifier(undefined);
      const baselineResult = await executeRemediationCycles(input, {
        store: baselineStore.store,
        verify: baselineVerifier.verify,
      });

      expect(baselineResult).toEqual({ outcome: 'incomplete', cycles: expectedLimit });
      expect(baselineVerifier.verifiedCycles).toEqual(
        Array.from({ length: expectedLimit }, (_, i) => i + 1),
      );
      expect(baselineStore.appended.map((record) => record.cycle)).toEqual(
        Array.from({ length: expectedLimit }, (_, i) => i + 1),
      );
      expect(baselineStore.records).toHaveLength(expectedLimit);

      for (let prefixLength = 0; prefixLength <= expectedLimit; prefixLength += 1) {
        const prefix = baselineStore.records.slice(0, prefixLength);
        const resumedStore = createLockedStore(prefix);
        const resumedVerifier = makeVerifier(undefined);
        const resumedResult = await executeRemediationCycles(input, {
          store: resumedStore.store,
          verify: resumedVerifier.verify,
        });

        const expectedRemaining = Array.from(
          { length: expectedLimit - prefixLength },
          (_, i) => prefixLength + i + 1,
        );
        expect(resumedResult).toEqual(baselineResult);
        expect(resumedVerifier.verifiedCycles).toEqual(expectedRemaining);
        expect(resumedStore.appended).toEqual(baselineStore.records.slice(prefixLength));
        expect(resumedStore.records).toEqual(baselineStore.records);
      }
    },
  );

  it.each(limitMatrix)(
    'matches uninterrupted resolution on the last allowed attempt across every feasible prefix ($label)',
    async ({ maxIterations, verificationCap, expectedLimit }) => {
      const node = makeNode(maxIterations);
      const input = {
        runId: 'run-cap-matrix',
        node,
        ...(verificationCap === undefined ? {} : { verificationCap }),
      };

      const baselineStore = createLockedStore();
      const baselineVerifier = makeVerifier(expectedLimit);
      const baselineResult = await executeRemediationCycles(input, {
        store: baselineStore.store,
        verify: baselineVerifier.verify,
      });

      expect(baselineResult).toEqual({ outcome: 'resolved', cycles: expectedLimit });
      expect(baselineVerifier.verifiedCycles).toEqual(
        Array.from({ length: expectedLimit }, (_, i) => i + 1),
      );
      expect(baselineStore.records[expectedLimit - 1]?.outcome).toBe('resolved');

      for (let prefixLength = 0; prefixLength <= expectedLimit; prefixLength += 1) {
        const prefix = baselineStore.records.slice(0, prefixLength);
        const resumedStore = createLockedStore(prefix);
        const resumedVerifier = makeVerifier(expectedLimit);
        const resumedResult = await executeRemediationCycles(input, {
          store: resumedStore.store,
          verify: resumedVerifier.verify,
        });

        const expectedRemaining = Array.from(
          { length: expectedLimit - prefixLength },
          (_, i) => prefixLength + i + 1,
        );
        expect(resumedResult).toEqual(baselineResult);
        expect(resumedVerifier.verifiedCycles).toEqual(expectedRemaining);
        expect(resumedStore.appended).toEqual(baselineStore.records.slice(prefixLength));
        expect(resumedStore.records).toEqual(baselineStore.records);
      }
    },
  );

  it.each([
    { maxIterations: 2, verificationCap: undefined, resolveAt: 1 },
    { maxIterations: 2, verificationCap: 2, resolveAt: 1 },
    { maxIterations: 3, verificationCap: 2, resolveAt: 1 },
    { maxIterations: 3, verificationCap: undefined, resolveAt: 1 },
    { maxIterations: 3, verificationCap: undefined, resolveAt: 2 },
    { maxIterations: 3, verificationCap: 4, resolveAt: 2 },
  ] as const)(
    'replays early-resolved histories across feasible prefixes without extra work (max=$maxIterations, cap=$verificationCap, resolveAt=$resolveAt)',
    async ({ maxIterations, verificationCap, resolveAt }) => {
      const node = makeNode(maxIterations);
      const input = {
        runId: 'run-cap-matrix',
        node,
        ...(verificationCap === undefined ? {} : { verificationCap }),
      };

      const baselineStore = createLockedStore();
      const baselineVerifier = makeVerifier(resolveAt);
      const baselineResult = await executeRemediationCycles(input, {
        store: baselineStore.store,
        verify: baselineVerifier.verify,
      });

      expect(baselineResult).toEqual({ outcome: 'resolved', cycles: resolveAt });
      expect(baselineStore.records).toHaveLength(resolveAt);

      for (let prefixLength = 0; prefixLength <= resolveAt; prefixLength += 1) {
        const prefix = baselineStore.records.slice(0, prefixLength);
        const resumedStore = createLockedStore(prefix);
        const resumedVerifier = makeVerifier(resolveAt);
        const resumedResult = await executeRemediationCycles(input, {
          store: resumedStore.store,
          verify: resumedVerifier.verify,
        });

        const expectedRemaining = Array.from(
          { length: resolveAt - prefixLength },
          (_, i) => prefixLength + i + 1,
        );
        expect(resumedResult).toEqual(baselineResult);
        expect(resumedVerifier.verifiedCycles).toEqual(expectedRemaining);
        expect(resumedStore.appended).toEqual(baselineStore.records.slice(prefixLength));
        expect(resumedStore.records).toEqual(baselineStore.records);
      }
    },
  );

  it('returns existing cycle count without extra work when replay cap is tighter than valid persisted history', async () => {
    const unresolvedHistory = [makeRecord(3, 1, 'unresolved'), makeRecord(3, 2, 'unresolved')];
    const unresolvedStore = createLockedStore(unresolvedHistory);
    const unresolvedVerifier = makeVerifier(3);
    expect(
      await executeRemediationCycles(
        { runId: 'run-cap-matrix', node: makeNode(3), verificationCap: 1 },
        { store: unresolvedStore.store, verify: unresolvedVerifier.verify },
      ),
    ).toEqual({ outcome: 'incomplete', cycles: 2 });
    expect(unresolvedVerifier.verifiedCycles).toEqual([]);
    expect(unresolvedStore.appended).toEqual([]);
    expect(unresolvedStore.records).toEqual(unresolvedHistory);

    const resolvedHistory = [
      makeRecord(3, 1, 'unresolved'),
      makeRecord(3, 2, 'unresolved'),
      makeRecord(3, 3, 'resolved'),
    ];
    const resolvedStore = createLockedStore(resolvedHistory);
    const resolvedVerifier = makeVerifier(3);
    expect(
      await executeRemediationCycles(
        { runId: 'run-cap-matrix', node: makeNode(3), verificationCap: 1 },
        { store: resolvedStore.store, verify: resolvedVerifier.verify },
      ),
    ).toEqual({ outcome: 'resolved', cycles: 3 });
    expect(resolvedVerifier.verifiedCycles).toEqual([]);
    expect(resolvedStore.appended).toEqual([]);
    expect(resolvedStore.records).toEqual(resolvedHistory);
  });

  it('rejects histories that skip cycles, duplicate cycles, exceed maxIterations, or continue past resolution', async () => {
    const malformedCases: Array<{ label: string; maxIterations: number; history: CycleRecord[] }> =
      [
        {
          label: 'skips cycle 1',
          maxIterations: 3,
          history: [makeRecord(3, 2, 'unresolved')],
        },
        {
          label: 'skips cycle 2',
          maxIterations: 3,
          history: [makeRecord(3, 1, 'unresolved'), makeRecord(3, 3, 'unresolved')],
        },
        {
          label: 'duplicates cycle 1',
          maxIterations: 3,
          history: [makeRecord(3, 1, 'unresolved'), makeRecord(3, 1, 'unresolved')],
        },
        {
          label: 'continues unresolved past resolution at cycle 1',
          maxIterations: 3,
          history: [makeRecord(3, 1, 'resolved'), makeRecord(3, 2, 'unresolved')],
        },
        {
          label: 'continues resolved past resolution at cycle 1',
          maxIterations: 3,
          history: [makeRecord(3, 1, 'resolved'), makeRecord(3, 2, 'resolved')],
        },
        {
          label: 'continues past resolution at cycle 2',
          maxIterations: 3,
          history: [
            makeRecord(3, 1, 'unresolved'),
            makeRecord(3, 2, 'resolved'),
            makeRecord(3, 3, 'unresolved'),
          ],
        },
        {
          label: 'exceeds node maxIterations of 1',
          maxIterations: 1,
          history: [makeRecord(1, 1, 'unresolved'), makeRecord(1, 2, 'unresolved')],
        },
        {
          label: 'exceeds node maxIterations of 3',
          maxIterations: 3,
          history: [
            makeRecord(3, 1, 'unresolved'),
            makeRecord(3, 2, 'unresolved'),
            makeRecord(3, 3, 'unresolved'),
            makeRecord(3, 4, 'unresolved'),
          ],
        },
      ];

    for (const { maxIterations, history } of malformedCases) {
      const locked = createLockedStore(history);
      const verifier = makeVerifier(undefined);
      await expect(
        executeRemediationCycles(
          { runId: 'run-cap-matrix', node: makeNode(maxIterations), verificationCap: 3 },
          { store: locked.store, verify: verifier.verify },
        ),
      ).rejects.toThrow('Invalid cycle history');
      expect(verifier.verifiedCycles).toEqual([]);
      expect(locked.appended).toEqual([]);
      expect(locked.records).toEqual(history);
    }
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2 ** 53])(
    'rejects invalid verificationCap %s before locking, verifying, or appending',
    async (verificationCap) => {
      const locked = createLockedStore();
      const verifier = makeVerifier(undefined);
      await expect(
        executeRemediationCycles(
          { runId: 'run-cap-matrix', node: makeNode(3), verificationCap },
          { store: locked.store, verify: verifier.verify },
        ),
      ).rejects.toThrow('Invalid verification cap');
      expect(locked.events).toEqual([]);
      expect(verifier.verifiedCycles).toEqual([]);
      expect(locked.appended).toEqual([]);
      expect(locked.records).toEqual([]);
    },
  );

  it.each([0, 4, 1.5])(
    'rejects invalid node maxIterations %s before locking, verifying, or appending',
    async (maxIterations) => {
      const locked = createLockedStore();
      const verifier = makeVerifier(undefined);
      await expect(
        executeRemediationCycles(
          { runId: 'run-cap-matrix', node: makeNode(maxIterations) },
          { store: locked.store, verify: verifier.verify },
        ),
      ).rejects.toThrow();
      expect(locked.events).toEqual([]);
      expect(verifier.verifiedCycles).toEqual([]);
      expect(locked.appended).toEqual([]);
      expect(locked.records).toEqual([]);
    },
  );

  it('serializes concurrent replay calls from a persisted prefix without repeating cycles', async () => {
    const prefix = [makeRecord(3, 1, 'unresolved')];
    const locked = createLockedStore(prefix);
    const verifier = makeVerifier(3);
    const input = { runId: 'run-cap-matrix', node: makeNode(3), verificationCap: 3 };

    const results = await Promise.all([
      executeRemediationCycles(input, { store: locked.store, verify: verifier.verify }),
      executeRemediationCycles(input, { store: locked.store, verify: verifier.verify }),
    ]);

    expect(results).toEqual([
      { outcome: 'resolved', cycles: 3 },
      { outcome: 'resolved', cycles: 3 },
    ]);
    expect(locked.getMaxConcurrentInLock()).toBe(1);
    expect(verifier.verifiedCycles).toEqual([2, 3]);
    expect(locked.appended.map((record) => record.cycle)).toEqual([2, 3]);
    expect(locked.records.map((record) => record.cycle)).toEqual([1, 2, 3]);
  });
});
