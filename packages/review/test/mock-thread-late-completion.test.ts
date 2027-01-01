import type { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerOptions } from 'node:worker_threads';
import type { ReviewInput } from '../src/types.js';
import type { MockFindingObservation } from '../src/mock-gateway.js';

interface FakeWorkerControl {
  readonly worker: EventEmitter & { terminate(): Promise<number> };
  readonly options: WorkerOptions | undefined;
  readonly emitMessage: (payload: unknown) => void;
  readonly emitError: (error: Error) => void;
  readonly emitExit: (code: number) => void;
  readonly resolveTermination: (code?: number) => void;
  readonly rejectTermination: (error: Error) => void;
  terminations: number;
}

const harness = vi.hoisted(() => ({
  workers: [] as FakeWorkerControl[],
  nextReject: undefined as Error | undefined,
  autoResolveTermination: false,
}));

vi.mock('node:worker_threads', async () => {
  const { EventEmitter: EE } = await import('node:events');
  class FakeWorker extends EE {
    readonly control: FakeWorkerControl;

    constructor(_filename: string | URL, options?: WorkerOptions) {
      super();
      let resolveTerm!: (code: number) => void;
      let rejectTerm!: (error: Error) => void;
      let terminationPromise: Promise<number> | undefined;
      const control: FakeWorkerControl = {
        worker: this,
        options,
        terminations: 0,
        emitMessage: (payload) => {
          this.emit('message', payload);
        },
        emitError: (error) => {
          this.emit('error', error);
        },
        emitExit: (code) => {
          this.emit('exit', code);
        },
        resolveTermination: (code = 0) => {
          resolveTerm?.(code);
        },
        rejectTermination: (error) => {
          rejectTerm?.(error);
        },
      };

      Object.defineProperty(this, 'terminate', {
        value: () => {
          control.terminations += 1;
          if (!terminationPromise) {
            terminationPromise = new Promise<number>((resolve, reject) => {
              resolveTerm = resolve;
              rejectTerm = reject;
            });
            if (harness.nextReject) {
              const error = harness.nextReject;
              harness.nextReject = undefined;
              queueMicrotask(() => rejectTerm(error));
            } else if (harness.autoResolveTermination) {
              queueMicrotask(() => resolveTerm(0));
            }
          }
          return terminationPromise;
        },
      });

      this.control = control;
      harness.workers.push(control);
    }

    terminate(): Promise<number> {
      return Promise.resolve(0);
    }
  }
  return { Worker: FakeWorker };
});

import { executeMockStage, executeObservedMockStage } from '../src/bounded-mock-stage.js';

function makeInput(): ReviewInput {
  return {
    tenantId: '00000000-0000-4000-8000-000000000001',
    repository: 'synthetic/late-completion',
    pullRequestNumber: 7,
    headSha: 'a'.repeat(40),
    files: [{ path: 'src/safe.ts', content: 'export const ok = true;\n' }],
  };
}

function makeSuccessMessage(input: ReviewInput, observed: boolean) {
  const result = {
    tenantId: input.tenantId,
    repository: input.repository,
    pullRequestNumber: input.pullRequestNumber,
    headSha: input.headSha,
    findings: [],
    execution: { status: 'completed' as const },
    decision: { outcome: 'non_blocking' as const },
  };
  const publication = {
    dryRun: true as const,
    headSha: input.headSha,
    writes: [],
  };
  const observations: readonly MockFindingObservation[] = [];
  return observed ? { result, publication, observations } : { result, publication };
}

function expectTimedOut(result: Awaited<ReturnType<typeof executeMockStage>>, headSha: string) {
  expect(result).toEqual({
    executionStatus: 'timed_out',
    decision: 'incomplete',
    headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      reason: 'deadline_exceeded',
    },
  });
  expect(result.evidence.result).toBeUndefined();
  expect(result.evidence.publication).toBeUndefined();
  expect(result.evidence).not.toHaveProperty('observations');
}

function expectCancelled(result: Awaited<ReturnType<typeof executeMockStage>>, headSha: string) {
  expect(result).toEqual({
    executionStatus: 'cancelled',
    decision: 'incomplete',
    headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      reason: 'cancelled',
    },
  });
  expect(result.evidence.result).toBeUndefined();
  expect(result.evidence.publication).toBeUndefined();
  expect(result.evidence).not.toHaveProperty('observations');
}

const modes = [
  { name: 'fixed', run: executeMockStage, observed: false },
  { name: 'observed', run: executeObservedMockStage, observed: true },
] as const;

let nowMs = 1_000;
let nowSpy: { mockRestore(): void };

beforeEach(() => {
  vi.useFakeTimers();
  harness.workers.length = 0;
  harness.nextReject = undefined;
  harness.autoResolveTermination = false;
  nowMs = 1_000;
  nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
});

afterEach(() => {
  nowSpy.mockRestore();
  vi.useRealTimers();
});

describe('mock thread late completion deadline enforcement', () => {
  for (const mode of modes) {
    describe(`${mode.name} mode`, () => {
      it('releases a successful result when termination finishes before the deadline', async () => {
        const input = makeInput();
        const pending = mode.run(input, 50);
        const control = harness.workers[0]!;

        nowMs = 1_020;
        control.emitMessage(makeSuccessMessage(input, mode.observed));
        nowMs = 1_049;
        control.resolveTermination();

        const result = await pending;
        expect(result.executionStatus).toBe('completed');
        expect(result.decision).toBe('non_blocking');
        expect(result.headSha).toBe(input.headSha);
        expect(result.evidence.publication).toMatchObject({ dryRun: true, writes: [] });
        if (mode.observed) {
          expect(result.evidence.observations).toEqual([]);
        } else {
          expect(result.evidence).not.toHaveProperty('observations');
        }
        expect(control.terminations).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
      });

      it('times out at exact expiry when termination settles at elapsed === timeoutMs without timer delivery', async () => {
        const input = makeInput();
        const pending = mode.run(input, 50);
        const control = harness.workers[0]!;

        nowMs = 1_010;
        control.emitMessage(makeSuccessMessage(input, mode.observed));
        nowMs = 1_050;
        control.resolveTermination();

        expectTimedOut(await pending, input.headSha);
        expect(control.terminations).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
      });

      it('times out when a successful message arrives after the deadline without timer delivery', async () => {
        const input = makeInput();
        const pending = mode.run(input, 50);
        const control = harness.workers[0]!;

        nowMs = 1_060;
        control.emitMessage(makeSuccessMessage(input, mode.observed));
        nowMs = 1_065;
        control.resolveTermination();

        expectTimedOut(await pending, input.headSha);
        expect(control.terminations).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
      });

      it('times out when termination stretches past the deadline after an early message without timer delivery', async () => {
        const input = makeInput();
        const pending = mode.run(input, 50);
        const control = harness.workers[0]!;

        nowMs = 1_010;
        control.emitMessage(makeSuccessMessage(input, mode.observed));
        nowMs = 1_090;
        control.resolveTermination();

        expectTimedOut(await pending, input.headSha);
        expect(control.terminations).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
      });

      it('keeps cancellation precedence over late completion and deadline expiry during termination', async () => {
        const input = makeInput();
        const controller = new AbortController();
        const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');
        const pending = mode.run(input, 50, controller.signal);
        const control = harness.workers[0]!;

        nowMs = 1_010;
        control.emitMessage(makeSuccessMessage(input, mode.observed));
        controller.abort();
        nowMs = 1_120;
        control.resolveTermination();

        expectCancelled(await pending, input.headSha);
        expect(control.terminations).toBe(1);
        expect(removeSpy).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      });

      it('keeps cancellation precedence before the deadline during termination', async () => {
        const input = makeInput();
        const controller = new AbortController();
        const pending = mode.run(input, 50, controller.signal);
        const control = harness.workers[0]!;

        nowMs = 1_010;
        control.emitMessage(makeSuccessMessage(input, mode.observed));
        controller.abort();
        nowMs = 1_020;
        control.resolveTermination();

        expectCancelled(await pending, input.headSha);
        expect(control.terminations).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
      });

      it('cleans up exactly once when message, timer, error, exit and abort all fire before termination resolves', async () => {
        const input = makeInput();
        const controller = new AbortController();
        const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');
        const pending = mode.run(input, 50, controller.signal);
        const control = harness.workers[0]!;

        nowMs = 1_010;
        control.emitMessage(makeSuccessMessage(input, mode.observed));
        vi.advanceTimersByTime(50);
        control.emitError(new Error('late error'));
        control.emitExit(1);
        controller.abort();
        nowMs = 1_080;
        control.resolveTermination();

        expectCancelled(await pending, input.headSha);
        expect(control.terminations).toBe(1);
        expect(removeSpy).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      });
    });
  }

  it('keeps the timer wakeup when the timer callback fires before the monotonic clock crosses timeoutMs', async () => {
    const input = makeInput();
    const pending = executeMockStage(input, 50);
    const control = harness.workers[0]!;

    nowMs = 1_010;
    vi.advanceTimersByTime(50);
    control.resolveTermination();

    expectTimedOut(await pending, input.headSha);
    expect(control.terminations).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns failed incomplete result when termination rejects past the deadline', async () => {
    const input = makeInput();
    const pending = executeMockStage(input, 50);
    const control = harness.workers[0]!;

    nowMs = 1_070;
    control.emitMessage(makeSuccessMessage(input, false));
    control.rejectTermination(new Error('termination failed'));

    const result = await pending;
    expect(result).toEqual({
      executionStatus: 'failed',
      decision: 'incomplete',
      headSha: input.headSha,
      evidence: {
        model: 'ctr-mock/heuristic-v1',
        reason: 'execution_failed',
      },
    });
    expect(result.evidence.result).toBeUndefined();
    expect(result.evidence.publication).toBeUndefined();
    expect(control.terminations).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
