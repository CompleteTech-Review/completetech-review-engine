import { describe, expect, it, beforeEach, vi } from 'vitest';
import type { WorkerOptions } from 'node:worker_threads';
import type * as WorkerThreads from 'node:worker_threads';
import type { ReviewInput } from '../src/types.js';

const observed = vi.hoisted(() => ({
  workers: [] as { readonly threadId: number }[],
  options: [] as WorkerOptions[],
  terminations: 0,
  holdTermination: undefined as ((workerData: unknown) => Promise<void>) | undefined,
}));

// This records actual native workers. It adds no command port or injectable worker to
// production; only the native termination promise may be held by a controlled test.
vi.mock('node:worker_threads', async (importOriginal) => {
  const native = await importOriginal<typeof WorkerThreads>();
  class ObservedWorker extends native.Worker {
    constructor(filename: string | URL, options?: WorkerOptions) {
      super(filename, options);
      observed.workers.push(this);
      observed.options.push(options ?? {});
    }
    override terminate(): Promise<number> {
      observed.terminations += 1;
      const finished = super.terminate();
      const hold = observed.holdTermination;
      return hold
        ? finished.then(async (code) => {
            await hold(observed.options[observed.workers.indexOf(this)]?.workerData);
            return code;
          })
        : finished;
    }
  }
  return { ...native, Worker: ObservedWorker };
});

import { executeMockStage, executeObservedMockStage } from '../src/bounded-mock-stage.js';

function input(): ReviewInput {
  return {
    tenantId: '00000000-0000-4000-8000-000000000001',
    repository: 'synthetic/synthetic-review-example',
    pullRequestNumber: 1,
    headSha: 'a'.repeat(40),
    files: [{ path: 'safe.tsx', content: 'export const answer = 42;\n' }],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  observed.workers.length = 0;
  observed.options.length = 0;
  observed.terminations = 0;
  observed.holdTermination = undefined;
});

describe('bounded shared mock stage', () => {
  it('runs the real pipeline and terminates its owned credential-free bounded worker', async () => {
    const result = await executeMockStage(input(), 10000);
    expect(result.executionStatus).toBe('completed');
    expect(result.decision).toBe('non_blocking');
    expect(result.evidence.result?.findings).toEqual([]);
    expect(result.evidence.publication).toMatchObject({ dryRun: true, writes: [] });
    expect(observed.options).toHaveLength(1);
    expect(observed.options[0]?.env).toEqual({});
    expect(observed.options[0]?.execArgv).toEqual([]);
    expect(observed.options[0]?.resourceLimits?.maxOldGenerationSizeMb).toBe(256);
    expect(observed.terminations).toBe(1);
    expect(observed.workers.every((worker) => worker.threadId === -1)).toBe(true);
  }, 15000);

  it('keeps the captured identity and file bytes when the caller mutates its original input', async () => {
    const original = input();
    const pending = executeMockStage(original, 10000);
    Object.assign(original, {
      headSha: 'b'.repeat(40),
      tenantId: 'changed',
      repository: 'changed/repo',
    });
    Object.assign(original.files[0]!, { content: 'eval("changed");' });
    const result = await pending;
    expect(result.executionStatus).toBe('completed');
    expect(result.headSha).toBe('a'.repeat(40));
    expect(result.evidence.result).toMatchObject({
      tenantId: '00000000-0000-4000-8000-000000000001',
      repository: 'synthetic/synthetic-review-example',
      findings: [],
    });
  }, 15000);

  it('does not release completion until the actual native termination promise settles', async () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    observed.holdTermination = () => barrier;
    let settled = false;
    // Exercise the legacy path with the same two findings as the observed
    // stage without paying for another native worker just for this assertion.
    const legacy = {
      ...input(),
      files: [{ path: 'src/index.ts', content: 'export const run = (x: string) => eval(x);' }],
    };
    const pending = executeMockStage(legacy, 10000).then((result) => {
      settled = true;
      return result;
    });
    try {
      await vi.waitFor(() => expect(observed.terminations).toBe(1), { timeout: 12000 });
      expect(settled).toBe(false);
      release();
      const result = await pending;
      expect(result.executionStatus).toBe('completed');
      expect(result.evidence.result?.findings).toHaveLength(2);
      expect(result.evidence).not.toHaveProperty('observations');
      expect(observed.workers[0]?.threadId).toBe(-1);
    } finally {
      release();
      await pending;
    }
  }, 15000);

  it('honors cancellation while successful result cleanup is still awaiting termination', async () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    observed.holdTermination = () => barrier;
    const controller = new AbortController();
    const pending = executeMockStage(input(), 10000, controller.signal);
    try {
      await vi.waitFor(() => expect(observed.terminations).toBe(1), { timeout: 12000 });
      controller.abort();
      release();
      const result = await pending;
      expect(result.executionStatus).toBe('cancelled');
      expect(result.evidence.result).toBeUndefined();
      expect(result.evidence.publication).toBeUndefined();
    } finally {
      release();
      await pending;
    }
  }, 15000);

  it.each([false, true])(
    'returns an incomplete failure when termination acknowledgement rejects for observed=%s',
    async (observedStage) => {
      const entered = deferred<void>();
      const rejectAck = deferred<void>();
      observed.holdTermination = async (workerData) => {
        expect(observed.workers[0]?.threadId).toBe(-1);
        if (observedStage) expect(workerData).toMatchObject({ mode: 'observed-mock-v1' });
        else expect(workerData).not.toHaveProperty('mode');
        entered.resolve();
        await rejectAck.promise;
      };
      const controller = new AbortController();
      const clearedTimers = vi.spyOn(globalThis, 'clearTimeout');
      const adds = vi.spyOn(controller.signal, 'addEventListener');
      const removes = vi.spyOn(controller.signal, 'removeEventListener');

      const stage = observedStage ? executeObservedMockStage : executeMockStage;
      const pending = stage(input(), 10000, controller.signal);
      try {
        await entered.promise;
        rejectAck.reject(new Error('controlled termination acknowledgement failure'));
        const result = await pending;
        expect(result).toMatchObject({ executionStatus: 'failed', decision: 'incomplete' });
        expect(result.evidence.publication).toBeUndefined();
        expect(observed.workers).toHaveLength(1);
        expect(observed.workers.every((worker) => worker.threadId === -1)).toBe(true);
        expect(adds).toHaveBeenCalledTimes(1);
        expect(removes).toHaveBeenCalledTimes(1);
        expect(clearedTimers).toHaveBeenCalled();
      } finally {
        rejectAck.reject(new Error('release held termination acknowledgement'));
        await pending;
      }
    },
    30000,
  );

  it('times out and cancels started native workers without leaking a late result', async () => {
    const timed = await executeMockStage(input(), 1);
    expect(timed.executionStatus).toBe('timed_out');
    expect(timed.evidence.result).toBeUndefined();
    const controller = new AbortController();
    const pending = executeMockStage(input(), 10000, controller.signal);
    controller.abort();
    expect((await pending).executionStatus).toBe('cancelled');
    expect(observed.workers.every((worker) => worker.threadId === -1)).toBe(true);
  });

  it('keeps a timed-out execution from affecting another concurrent execution', async () => {
    const workersAtSettlement: number[] = [];
    const recordSettlement = <T>(result: T): T => {
      workersAtSettlement.push(observed.workers.length);
      return result;
    };
    const [timed, completed] = await Promise.all([
      executeMockStage(input(), 1).then(recordSettlement),
      executeMockStage({ ...input(), headSha: 'b'.repeat(40) }, 10000).then(recordSettlement),
    ]);
    expect(workersAtSettlement).toEqual([2, 2]);
    expect(timed).toMatchObject({
      executionStatus: 'timed_out',
      decision: 'incomplete',
      headSha: 'a'.repeat(40),
      evidence: { reason: 'deadline_exceeded' },
    });
    expect(timed.evidence.result).toBeUndefined();
    expect(timed.evidence.publication).toBeUndefined();
    expect(completed).toMatchObject({
      executionStatus: 'completed',
      decision: 'non_blocking',
      headSha: 'b'.repeat(40),
      evidence: { publication: { dryRun: true, writes: [] } },
    });
    expect(observed.workers).toHaveLength(2);
    expect(observed.workers.every((worker) => worker.threadId === -1)).toBe(true);
  }, 15000);

  it('rejects already cancelled or invalid-budget work without starting native workers', async () => {
    const controller = new AbortController();
    controller.abort();
    expect((await executeMockStage(input(), 10000, controller.signal)).executionStatus).toBe(
      'cancelled',
    );
    for (const budget of [0, -1, NaN, Infinity, 1.5, 10001])
      expect((await executeMockStage(input(), budget)).executionStatus).toBe('failed');
    expect(observed.workers).toHaveLength(0);
  });

  it('rejects accessors without evaluating them and rejects cycles, methods and sparse arrays', async () => {
    let reads = 0;
    const accessor = input();
    Object.defineProperty(accessor, 'repository', {
      enumerable: true,
      get() {
        reads += 1;
        return 'changed/repo';
      },
    });
    const cycle = input() as ReviewInput & { cycle?: unknown };
    cycle.cycle = cycle;
    const method = { ...input(), toJSON: () => ({}) };
    const nonplain = { ...input(), files: [new Date()] };
    const binary = { ...input(), files: [new Uint8Array(4)] };
    const sparse = { ...input(), files: new Array(2) };
    const extra = input();
    Object.assign(extra.files, { extra: 'not an array element' });
    for (const invalid of [accessor, cycle, method, nonplain, binary, sparse, extra])
      expect((await executeMockStage(invalid as ReviewInput, 10000)).executionStatus).toBe(
        'failed',
      );
    expect(reads).toBe(0);
    expect(observed.workers).toHaveLength(0);
  });

  it('measures the input budget in UTF-8 bytes before any worker allocation', async () => {
    const oversized = {
      ...input(),
      files: [{ path: 'x.tsx', content: 'é'.repeat(10 * 1024 * 1024) }],
    };
    expect((await executeMockStage(oversized, 10000)).executionStatus).toBe('failed');
    const hugeKey = { ...input(), ['é'.repeat(10 * 1024 * 1024)]: true };
    expect((await executeMockStage(hugeKey, 10000)).executionStatus).toBe('failed');
    expect(observed.workers).toHaveLength(0);
  });
});
