import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerOptions } from 'node:worker_threads';
import type * as WorkerThreads from 'node:worker_threads';
import type { ReviewInput } from '@ctr/review';

const observed = vi.hoisted(() => ({
  workers: [] as { readonly threadId: number }[],
  options: [] as WorkerOptions[],
  holdTermination: undefined as ((workerData: unknown) => Promise<void>) | undefined,
}));

vi.mock('node:worker_threads', async (importOriginal) => {
  const native = await importOriginal<typeof WorkerThreads>();
  class ObservedWorker extends native.Worker {
    constructor(filename: string | URL, options?: WorkerOptions) {
      super(filename, options);
      observed.workers.push(this);
      observed.options.push(options ?? {});
    }
    override terminate(): Promise<number> {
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

import { executeMockStageSequence } from '../src/mock-stage.js';

const input: ReviewInput = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  repository: 'synthetic/synthetic-review-example',
  pullRequestNumber: 1,
  headSha: 'a'.repeat(40),
  files: [{ path: 'safe.tsx', content: 'export const answer = 42;\n' }],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('real mock sequence worker cleanup', () => {
  beforeEach(() => {
    observed.workers.length = 0;
    observed.options.length = 0;
    observed.holdTermination = undefined;
  });

  afterEach(() => {
    observed.holdTermination = undefined;
  });

  it.each([1, 2])(
    'withholds publication and stops after stage %i cleanup rejection',
    async (stage) => {
      const entered = deferred<void>();
      const rejectAck = deferred<void>();
      let acknowledgements = 0;
      observed.holdTermination = async (workerData) => {
        acknowledgements += 1;
        if (acknowledgements === 1) expect(workerData).not.toHaveProperty('mode');
        if (acknowledgements === 2) expect(workerData).toMatchObject({ mode: 'observed-mock-v1' });
        if (acknowledgements === stage) {
          expect(observed.workers[acknowledgements - 1]?.threadId).toBe(-1);
          entered.resolve();
          await rejectAck.promise;
        }
      };

      const pending = executeMockStageSequence(input, 10000, new AbortController().signal, true);
      try {
        await entered.promise;
        rejectAck.reject(new Error('controlled termination acknowledgement failure'));
        const result = await pending;
        expect(result).toMatchObject({ executionStatus: 'failed', decision: 'incomplete' });
        expect(result.evidence.publication).toBeUndefined();
        expect(observed.workers).toHaveLength(stage);
        expect(observed.workers.every((worker) => worker.threadId === -1)).toBe(true);
      } finally {
        rejectAck.reject(new Error('release held acknowledgement'));
        await pending;
      }
    },
    30000,
  );

  it('drains delayed cleanup rejection competing with cancellation, then completes a fresh sequence', async () => {
    const entered = deferred<void>();
    const rejectAck = deferred<void>();
    observed.holdTermination = async () => {
      entered.resolve();
      await rejectAck.promise;
    };
    const controller = new AbortController();
    const pending = executeMockStageSequence(input, 10000, controller.signal, true);
    try {
      await entered.promise;
      controller.abort();
      rejectAck.reject(new Error('controlled termination acknowledgement failure'));
      const failed = await pending;
      expect(failed).toMatchObject({ executionStatus: 'failed', decision: 'incomplete' });
      expect(failed.evidence.publication).toBeUndefined();
      expect(observed.workers.every((worker) => worker.threadId === -1)).toBe(true);

      observed.holdTermination = undefined;
      const completed = await executeMockStageSequence(
        input,
        10000,
        new AbortController().signal,
        true,
      );
      expect(completed.executionStatus).toBe('completed');
      expect(completed.evidence.publication).toBeDefined();
      expect(observed.workers.every((worker) => worker.threadId === -1)).toBe(true);
    } finally {
      rejectAck.reject(new Error('release held acknowledgement'));
      await pending;
    }
  }, 30000);
});
