import { describe, expect, it } from 'vitest';
import {
  executeRemediationCycles,
  type CycleInput,
  type CycleRecord,
  type CycleStore,
} from '../src/remediation-cycles.js';

const baseNode = {
  id: 'review',
  type: 're_review',
  dependsOn: ['start'],
  config: { maxIterations: 3, scope: 'changed_files', timeoutMs: 1000, maxCostMicrousd: 100 },
} as const;

const baseInput: CycleInput = { runId: 'run-ack-loss', node: baseNode };

type FailureMode = 'before-commit' | 'after-commit';
type Outcome = 'resolved' | 'unresolved';

interface CycleScriptEntry {
  outcome: Outcome;
  evidenceRefs: string[];
}

interface FailureRule {
  cycle: number;
  mode: FailureMode;
  message: string;
}

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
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

interface Waiter {
  executor: string;
  gate: Deferred<void>;
}

interface ListObservation {
  executor: string;
  seq: number;
  cycles: number[];
  outcomes: Outcome[];
  evidenceRefs: string[][];
}

interface VerifyObservation {
  executor: string;
  seq: number;
  cycle: number;
  prefixSeenBeforeVerify: number[];
}

function createBarrierCycleStore(failures: readonly FailureRule[]) {
  const records: CycleRecord[] = [];
  const pendingFailures = [...failures];
  const waitQueue: Waiter[] = [];
  const queueResolvers: Array<{ target: number; resolve: () => void }> = [];
  const listObservations: ListObservation[] = [];
  const verifyObservations: VerifyObservation[] = [];
  const lastListByExecutor = new Map<string, { seq: number; cycles: number[] }>();
  const appendLog: Array<{
    executor: string;
    cycle: number;
    committed: boolean;
    error?: string;
  }> = [];

  let lockHeld = false;
  let seq = 0;

  function notifyQueueWaiters(): void {
    for (let i = queueResolvers.length - 1; i >= 0; i--) {
      const watcher = queueResolvers[i];
      if (watcher && waitQueue.length >= watcher.target) {
        queueResolvers.splice(i, 1);
        watcher.resolve();
      }
    }
  }

  function waitForQueued(count: number): Promise<void> {
    if (waitQueue.length >= count) return Promise.resolve();
    return new Promise((resolve) => {
      queueResolvers.push({ target: count, resolve });
    });
  }

  function queuedExecutors(): string[] {
    return waitQueue.map((entry) => entry.executor);
  }

  function releaseNext(): string {
    if (lockHeld) throw new Error('Cannot release next waiter while lock is still held');
    const next = waitQueue.shift();
    if (!next) throw new Error('No queued waiter to release');
    lockHeld = true;
    next.gate.resolve();
    return next.executor;
  }

  function forExecutor(executor: string): CycleStore {
    return {
      async withLock(_key, operation) {
        if (lockHeld) {
          const gate = createDeferred<void>();
          waitQueue.push({ executor, gate });
          notifyQueueWaiters();
          await gate.promise;
        } else {
          lockHeld = true;
        }
        try {
          return await operation();
        } finally {
          lockHeld = false;
        }
      },
      async list() {
        const snapshot = structuredClone(records);
        const currentSeq = ++seq;
        const cycles = snapshot.map((record) => record.cycle);
        listObservations.push({
          executor,
          seq: currentSeq,
          cycles,
          outcomes: snapshot.map((record) => record.outcome),
          evidenceRefs: snapshot.map((record) => [...record.evidenceRefs]),
        });
        lastListByExecutor.set(executor, { seq: currentSeq, cycles });
        return snapshot;
      },
      async append(record) {
        const failureIndex = pendingFailures.findIndex((rule) => rule.cycle === record.cycle);
        const rule = failureIndex === -1 ? undefined : pendingFailures[failureIndex];
        if (rule) {
          pendingFailures.splice(failureIndex, 1);
        }
        if (rule?.mode === 'before-commit') {
          appendLog.push({
            executor,
            cycle: record.cycle,
            committed: false,
            error: rule.message,
          });
          throw new Error(rule.message);
        }
        records.push(structuredClone(record));
        if (rule?.mode === 'after-commit') {
          appendLog.push({
            executor,
            cycle: record.cycle,
            committed: true,
            error: rule.message,
          });
          throw new Error(rule.message);
        }
        appendLog.push({ executor, cycle: record.cycle, committed: true });
      },
    };
  }

  function createVerifier(
    executor: string,
    script: Record<number, CycleScriptEntry>,
    hooks?: { beforeReturn?: (cycle: number) => Promise<void> },
  ) {
    return async ({ cycle }: { cycle: number }) => {
      const entry = script[cycle];
      if (!entry) throw new Error(`Unexpected verification for cycle ${cycle}`);
      const lastList = lastListByExecutor.get(executor);
      if (!lastList) throw new Error(`Executor ${executor} verified before calling list`);
      const currentSeq = ++seq;
      verifyObservations.push({
        executor,
        seq: currentSeq,
        cycle,
        prefixSeenBeforeVerify: [...lastList.cycles],
      });
      if (hooks?.beforeReturn) {
        await hooks.beforeReturn(cycle);
      }
      return { outcome: entry.outcome, evidenceRefs: [...entry.evidenceRefs] };
    };
  }

  return {
    records,
    listObservations,
    verifyObservations,
    appendLog,
    waitForQueued,
    queuedExecutors,
    releaseNext,
    forExecutor,
    createVerifier,
  };
}

async function runUninterrupted(input: CycleInput, script: Record<number, CycleScriptEntry>) {
  const store = createBarrierCycleStore([]);
  const result = await executeRemediationCycles(input, {
    store: store.forExecutor('baseline'),
    verify: store.createVerifier('baseline', script),
  });
  return {
    result,
    records: structuredClone(store.records),
    verifyCycles: store.verifyObservations.map((entry) => entry.cycle),
  };
}

function assertHistoryInvariants(
  records: readonly CycleRecord[],
  expectedCycles: readonly number[],
  expectedEvidence: readonly string[][],
  effectiveCap: number,
  verifyCycles: readonly number[],
) {
  expect(records.map((record) => record.cycle)).toEqual(expectedCycles);
  expect(records.map((record) => record.evidenceRefs)).toEqual(expectedEvidence);
  expect(verifyCycles.every((cycle) => cycle <= effectiveCap)).toBe(true);
}

describe('repeated ambiguous append recovery under lock contention', () => {
  it('handles repeated ack loss through unresolved exhaustion without repeating committed cycles', async () => {
    const script: Record<number, CycleScriptEntry> = {
      1: { outcome: 'unresolved', evidenceRefs: ['ev/exhaust-1a', 'ev/exhaust-1b'] },
      2: { outcome: 'unresolved', evidenceRefs: ['ev/exhaust-2a'] },
      3: { outcome: 'unresolved', evidenceRefs: ['ev/exhaust-3a', 'ev/exhaust-3b'] },
    };
    const baseline = await runUninterrupted(baseInput, script);

    const shared = createBarrierCycleStore([
      { cycle: 1, mode: 'after-commit', message: 'ack lost after commit at cycle 1' },
      { cycle: 2, mode: 'after-commit', message: 'ack lost after commit at cycle 2' },
    ]);
    const exec1VerifyReady = createDeferred<void>();

    const exec1 = executeRemediationCycles(baseInput, {
      store: shared.forExecutor('exec-1'),
      verify: shared.createVerifier('exec-1', script, {
        beforeReturn: async (cycle) => {
          if (cycle === 1) await exec1VerifyReady.promise;
        },
      }),
    });

    const exec2 = executeRemediationCycles(baseInput, {
      store: shared.forExecutor('exec-2'),
      verify: shared.createVerifier('exec-2', script),
    });
    const exec3 = executeRemediationCycles(baseInput, {
      store: shared.forExecutor('exec-3'),
      verify: shared.createVerifier('exec-3', script),
    });

    await shared.waitForQueued(2);
    expect(shared.queuedExecutors()).toEqual(['exec-2', 'exec-3']);

    exec1VerifyReady.resolve();
    await expect(exec1).rejects.toThrow('ack lost after commit at cycle 1');

    expect(shared.records.map((r) => r.cycle)).toEqual([1]);
    expect(shared.queuedExecutors()).toEqual(['exec-2', 'exec-3']);
    expect(shared.listObservations.map((o) => o.executor)).toEqual(['exec-1']);

    expect(shared.releaseNext()).toBe('exec-2');
    await expect(exec2).rejects.toThrow('ack lost after commit at cycle 2');

    expect(shared.records.map((r) => r.cycle)).toEqual([1, 2]);
    expect(shared.queuedExecutors()).toEqual(['exec-3']);
    expect(shared.listObservations[1]).toMatchObject({
      executor: 'exec-2',
      cycles: [1],
      outcomes: ['unresolved'],
      evidenceRefs: [['ev/exhaust-1a', 'ev/exhaust-1b']],
    });

    expect(shared.releaseNext()).toBe('exec-3');
    const finalResult = await exec3;

    expect(shared.listObservations[2]).toMatchObject({
      executor: 'exec-3',
      cycles: [1, 2],
      outcomes: ['unresolved', 'unresolved'],
      evidenceRefs: [['ev/exhaust-1a', 'ev/exhaust-1b'], ['ev/exhaust-2a']],
    });
    expect(shared.verifyObservations).toMatchObject([
      { executor: 'exec-1', cycle: 1, prefixSeenBeforeVerify: [] },
      { executor: 'exec-2', cycle: 2, prefixSeenBeforeVerify: [1] },
      { executor: 'exec-3', cycle: 3, prefixSeenBeforeVerify: [1, 2] },
    ]);

    const verifyCycles = shared.verifyObservations.map((entry) => entry.cycle);
    expect(finalResult).toEqual(baseline.result);
    expect(finalResult).toEqual({ outcome: 'incomplete', cycles: 3 });
    expect(shared.records).toEqual(baseline.records);
    expect(verifyCycles).toEqual(baseline.verifyCycles);
    expect(verifyCycles).toEqual([1, 2, 3]);
    assertHistoryInvariants(
      shared.records,
      [1, 2, 3],
      [['ev/exhaust-1a', 'ev/exhaust-1b'], ['ev/exhaust-2a'], ['ev/exhaust-3a', 'ev/exhaust-3b']],
      3,
      verifyCycles,
    );
  });

  it('stops on early resolution committed during the second lost acknowledgement', async () => {
    const script: Record<number, CycleScriptEntry> = {
      1: { outcome: 'unresolved', evidenceRefs: ['ev/early-1'] },
      2: { outcome: 'resolved', evidenceRefs: ['ev/early-proof-2a', 'ev/early-proof-2b'] },
    };
    const baseline = await runUninterrupted(baseInput, script);

    const shared = createBarrierCycleStore([
      { cycle: 1, mode: 'after-commit', message: 'ack lost after commit at cycle 1' },
      { cycle: 2, mode: 'after-commit', message: 'ack lost after commit at cycle 2' },
    ]);
    const exec1VerifyReady = createDeferred<void>();

    const exec1 = executeRemediationCycles(baseInput, {
      store: shared.forExecutor('exec-1'),
      verify: shared.createVerifier('exec-1', script, {
        beforeReturn: async (cycle) => {
          if (cycle === 1) await exec1VerifyReady.promise;
        },
      }),
    });
    const exec2 = executeRemediationCycles(baseInput, {
      store: shared.forExecutor('exec-2'),
      verify: shared.createVerifier('exec-2', script),
    });
    const exec3 = executeRemediationCycles(baseInput, {
      store: shared.forExecutor('exec-3'),
      verify: shared.createVerifier('exec-3', script),
    });

    await shared.waitForQueued(2);
    expect(shared.queuedExecutors()).toEqual(['exec-2', 'exec-3']);

    exec1VerifyReady.resolve();
    await expect(exec1).rejects.toThrow('ack lost after commit at cycle 1');

    expect(shared.releaseNext()).toBe('exec-2');
    await expect(exec2).rejects.toThrow('ack lost after commit at cycle 2');

    expect(shared.listObservations[1]).toMatchObject({
      executor: 'exec-2',
      cycles: [1],
      outcomes: ['unresolved'],
      evidenceRefs: [['ev/early-1']],
    });
    expect(shared.queuedExecutors()).toEqual(['exec-3']);

    expect(shared.releaseNext()).toBe('exec-3');
    const finalResult = await exec3;

    expect(shared.listObservations[2]).toMatchObject({
      executor: 'exec-3',
      cycles: [1, 2],
      outcomes: ['unresolved', 'resolved'],
      evidenceRefs: [['ev/early-1'], ['ev/early-proof-2a', 'ev/early-proof-2b']],
    });
    expect(shared.verifyObservations).toMatchObject([
      { executor: 'exec-1', cycle: 1, prefixSeenBeforeVerify: [] },
      { executor: 'exec-2', cycle: 2, prefixSeenBeforeVerify: [1] },
    ]);

    const verifyCycles = shared.verifyObservations.map((entry) => entry.cycle);
    expect(finalResult).toEqual(baseline.result);
    expect(finalResult).toEqual({ outcome: 'resolved', cycles: 2 });
    expect(shared.records).toEqual(baseline.records);
    expect(verifyCycles).toEqual(baseline.verifyCycles);
    expect(verifyCycles).toEqual([1, 2]);
    assertHistoryInvariants(
      shared.records,
      [1, 2],
      [['ev/early-1'], ['ev/early-proof-2a', 'ev/early-proof-2b']],
      3,
      verifyCycles,
    );
  });

  it('respects a lower verification cap after repeated lost acknowledgements', async () => {
    const cappedInput: CycleInput = { ...baseInput, verificationCap: 2 };
    const script: Record<number, CycleScriptEntry> = {
      1: { outcome: 'unresolved', evidenceRefs: ['ev/cap-1'] },
      2: { outcome: 'unresolved', evidenceRefs: ['ev/cap-2a', 'ev/cap-2b'] },
    };
    const baseline = await runUninterrupted(cappedInput, script);

    const shared = createBarrierCycleStore([
      { cycle: 1, mode: 'after-commit', message: 'ack lost after commit at cycle 1' },
      { cycle: 2, mode: 'after-commit', message: 'ack lost after commit at cycle 2' },
    ]);
    const exec1VerifyReady = createDeferred<void>();

    const exec1 = executeRemediationCycles(cappedInput, {
      store: shared.forExecutor('exec-1'),
      verify: shared.createVerifier('exec-1', script, {
        beforeReturn: async (cycle) => {
          if (cycle === 1) await exec1VerifyReady.promise;
        },
      }),
    });
    const exec2 = executeRemediationCycles(cappedInput, {
      store: shared.forExecutor('exec-2'),
      verify: shared.createVerifier('exec-2', script),
    });
    const exec3 = executeRemediationCycles(cappedInput, {
      store: shared.forExecutor('exec-3'),
      verify: shared.createVerifier('exec-3', script),
    });

    await shared.waitForQueued(2);
    exec1VerifyReady.resolve();
    await expect(exec1).rejects.toThrow('ack lost after commit at cycle 1');

    expect(shared.releaseNext()).toBe('exec-2');
    await expect(exec2).rejects.toThrow('ack lost after commit at cycle 2');

    expect(shared.queuedExecutors()).toEqual(['exec-3']);
    expect(shared.releaseNext()).toBe('exec-3');
    const finalResult = await exec3;

    expect(shared.listObservations[2]).toMatchObject({
      executor: 'exec-3',
      cycles: [1, 2],
      outcomes: ['unresolved', 'unresolved'],
      evidenceRefs: [['ev/cap-1'], ['ev/cap-2a', 'ev/cap-2b']],
    });
    expect(shared.verifyObservations).toMatchObject([
      { executor: 'exec-1', cycle: 1, prefixSeenBeforeVerify: [] },
      { executor: 'exec-2', cycle: 2, prefixSeenBeforeVerify: [1] },
    ]);

    const verifyCycles = shared.verifyObservations.map((entry) => entry.cycle);
    expect(finalResult).toEqual(baseline.result);
    expect(finalResult).toEqual({ outcome: 'incomplete', cycles: 2 });
    expect(shared.records).toEqual(baseline.records);
    expect(verifyCycles).toEqual(baseline.verifyCycles);
    expect(verifyCycles).toEqual([1, 2]);
    assertHistoryInvariants(
      shared.records,
      [1, 2],
      [['ev/cap-1'], ['ev/cap-2a', 'ev/cap-2b']],
      2,
      verifyCycles,
    );
  });

  it('retries only an uncommitted cycle on pre-commit failure while preserving later ack-loss recovery', async () => {
    const script: Record<number, CycleScriptEntry> = {
      1: { outcome: 'unresolved', evidenceRefs: ['ev/ctrl-1'] },
      2: { outcome: 'unresolved', evidenceRefs: ['ev/ctrl-2'] },
      3: { outcome: 'resolved', evidenceRefs: ['ev/ctrl-proof-3'] },
    };
    const baseline = await runUninterrupted(baseInput, script);

    const shared = createBarrierCycleStore([
      { cycle: 1, mode: 'before-commit', message: 'append failed before commit at cycle 1' },
      { cycle: 2, mode: 'after-commit', message: 'ack lost after commit at cycle 2' },
    ]);
    const exec1VerifyReady = createDeferred<void>();

    const exec1 = executeRemediationCycles(baseInput, {
      store: shared.forExecutor('exec-1'),
      verify: shared.createVerifier('exec-1', script, {
        beforeReturn: async (cycle) => {
          if (cycle === 1) await exec1VerifyReady.promise;
        },
      }),
    });
    const exec2 = executeRemediationCycles(baseInput, {
      store: shared.forExecutor('exec-2'),
      verify: shared.createVerifier('exec-2', script),
    });
    const exec3 = executeRemediationCycles(baseInput, {
      store: shared.forExecutor('exec-3'),
      verify: shared.createVerifier('exec-3', script),
    });

    await shared.waitForQueued(2);
    expect(shared.queuedExecutors()).toEqual(['exec-2', 'exec-3']);

    exec1VerifyReady.resolve();
    await expect(exec1).rejects.toThrow('append failed before commit at cycle 1');
    expect(shared.records).toEqual([]);

    expect(shared.releaseNext()).toBe('exec-2');
    await expect(exec2).rejects.toThrow('ack lost after commit at cycle 2');

    expect(shared.listObservations[1]).toMatchObject({
      executor: 'exec-2',
      cycles: [],
      outcomes: [],
      evidenceRefs: [],
    });
    expect(shared.records.map((r) => r.cycle)).toEqual([1, 2]);
    expect(shared.queuedExecutors()).toEqual(['exec-3']);

    expect(shared.releaseNext()).toBe('exec-3');
    const finalResult = await exec3;

    expect(shared.listObservations[2]).toMatchObject({
      executor: 'exec-3',
      cycles: [1, 2],
      outcomes: ['unresolved', 'unresolved'],
      evidenceRefs: [['ev/ctrl-1'], ['ev/ctrl-2']],
    });
    expect(shared.verifyObservations).toMatchObject([
      { executor: 'exec-1', cycle: 1, prefixSeenBeforeVerify: [] },
      { executor: 'exec-2', cycle: 1, prefixSeenBeforeVerify: [] },
      { executor: 'exec-2', cycle: 2, prefixSeenBeforeVerify: [] },
      { executor: 'exec-3', cycle: 3, prefixSeenBeforeVerify: [1, 2] },
    ]);
    expect(shared.appendLog).toEqual([
      {
        executor: 'exec-1',
        cycle: 1,
        committed: false,
        error: 'append failed before commit at cycle 1',
      },
      { executor: 'exec-2', cycle: 1, committed: true },
      {
        executor: 'exec-2',
        cycle: 2,
        committed: true,
        error: 'ack lost after commit at cycle 2',
      },
      { executor: 'exec-3', cycle: 3, committed: true },
    ]);

    const verifyCycles = shared.verifyObservations.map((entry) => entry.cycle);
    expect(finalResult).toEqual(baseline.result);
    expect(finalResult).toEqual({ outcome: 'resolved', cycles: 3 });
    expect(shared.records).toEqual(baseline.records);
    expect(verifyCycles).toEqual([1, 1, 2, 3]);
    assertHistoryInvariants(
      shared.records,
      [1, 2, 3],
      [['ev/ctrl-1'], ['ev/ctrl-2'], ['ev/ctrl-proof-3']],
      3,
      verifyCycles,
    );
  });
});
