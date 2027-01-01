import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockStageResult, ReviewInput } from '@ctr/review';

const stages = vi.hoisted(() => ({
  fixed: vi.fn(),
  observed: vi.fn(),
}));

vi.mock('@ctr/review', () => ({
  executeMockStage: stages.fixed,
  executeObservedMockStage: stages.observed,
}));

import { executeMockStageSequence } from '../src/mock-stage.js';

type ReleaseOrder = 'stopped_first' | 'sibling_first';

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

interface StageCall {
  readonly input: ReviewInput;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly deferred: Deferred<MockStageResult>;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeInput(
  label: string,
  headChar: string,
  pullRequestNumber: number,
  tenantSuffix: string,
): ReviewInput {
  return {
    tenantId: `00000000-0000-4000-8000-00000000000${tenantSuffix}`,
    repository: `synthetic/mock-isolation-${label}`,
    pullRequestNumber,
    headSha: headChar.repeat(40),
    files: [{ path: `src/${label}.ts`, content: `export const run = '${label}';\n` }],
  };
}

function stageResult(
  input: ReviewInput,
  marker: string,
  decision: MockStageResult['decision'],
  observed: boolean,
): MockStageResult {
  return {
    executionStatus: 'completed',
    decision,
    headSha: input.headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      result: { marker } as unknown as NonNullable<MockStageResult['evidence']['result']>,
      publication: {
        dryRun: true,
        headSha: input.headSha,
        marker,
        writes: [],
      } as unknown as NonNullable<MockStageResult['evidence']['publication']>,
      ...(observed
        ? {
            observations: [{ marker, headSha: input.headSha }] as unknown as NonNullable<
              MockStageResult['evidence']['observations']
            >,
          }
        : {}),
    },
  };
}

function callsFor(calls: StageCall[], headSha: string): StageCall[] {
  return calls.filter((call) => call.input.headSha === headSha);
}

async function flushMicrotasks(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

function expectStopped(
  actual: MockStageResult,
  input: ReviewInput,
  executionStatus: 'cancelled' | 'timed_out',
): void {
  expect(actual).toEqual({
    executionStatus,
    decision: 'incomplete',
    headSha: input.headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      reason: executionStatus === 'cancelled' ? 'cancelled' : 'deadline_exceeded',
    },
  });
  expect(actual.evidence.publication).toBeUndefined();
  expect(actual.evidence.observations).toBeUndefined();
  expect(actual.evidence.result).toBeUndefined();
}

function expectCompleted(
  actual: MockStageResult,
  input: ReviewInput,
  marker: string,
  decision: 'blocking' | 'non_blocking',
  observed: boolean,
): void {
  expect(actual.executionStatus).toBe('completed');
  expect(actual.decision).toBe(decision);
  expect(actual.headSha).toBe(input.headSha);
  expect(actual.evidence.model).toBe('ctr-mock/heuristic-v1');
  expect(actual.evidence.reason).toBeUndefined();
  expect(actual.evidence.result).toEqual({ marker });
  expect(actual.evidence.publication).toEqual({
    dryRun: true,
    headSha: input.headSha,
    marker,
    writes: [],
  });
  if (observed) {
    expect(actual.evidence.observations).toEqual([{ marker, headSha: input.headSha }]);
  } else {
    expect(actual.evidence.observations).toBeUndefined();
  }
}

describe('executeMockStageSequence overlapping run isolation', () => {
  let fixedCalls: StageCall[];
  let observedCalls: StageCall[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    fixedCalls = [];
    observedCalls = [];
    stages.fixed
      .mockReset()
      .mockImplementation((input: ReviewInput, timeoutMs: number, signal: AbortSignal) => {
        const pending = deferred<MockStageResult>();
        fixedCalls.push({ input, timeoutMs, signal, deferred: pending });
        return pending.promise;
      });
    stages.observed
      .mockReset()
      .mockImplementation((input: ReviewInput, timeoutMs: number, signal: AbortSignal) => {
        const pending = deferred<MockStageResult>();
        observedCalls.push({ input, timeoutMs, signal, deferred: pending });
        return pending.promise;
      });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe.each([
    { label: 'observed sibling', siblingObserved: true },
    { label: 'single-stage fallback sibling', siblingObserved: false },
  ])('$label', ({ siblingObserved }) => {
    it.each(['stopped_first', 'sibling_first'] as const)(
      'cancels run A in its observed stage without affecting run B (%s)',
      async (order: ReleaseOrder) => {
        const inputA = makeInput('a', 'a', 101, '1');
        const inputB = makeInput('b', 'b', 202, '2');
        const controllerA = new AbortController();
        const controllerB = new AbortController();

        const runA = executeMockStageSequence(inputA, 1_000, controllerA.signal, true);
        await flushMicrotasks();
        const [fixedA] = callsFor(fixedCalls, inputA.headSha);
        expect(fixedA?.timeoutMs).toBe(1_000);
        expect(fixedA?.signal).toBe(controllerA.signal);

        // Advance run A into its observed stage at t = 10_250 (750 ms remaining).
        vi.setSystemTime(10_250);
        fixedA!.deferred.resolve(stageResult(inputA, 'a-fixed', 'non_blocking', false));
        await flushMicrotasks();

        const [observedA] = callsFor(observedCalls, inputA.headSha);
        expect(observedA?.timeoutMs).toBe(750);
        expect(observedA?.signal).toBe(controllerA.signal);

        // Start run B while run A is paused in its observed stage.
        const runB = executeMockStageSequence(inputB, 1_500, controllerB.signal, siblingObserved);
        await flushMicrotasks();
        const [fixedB] = callsFor(fixedCalls, inputB.headSha);
        expect(fixedB?.timeoutMs).toBe(1_500);
        expect(fixedB?.signal).toBe(controllerB.signal);
        expect(callsFor(observedCalls, inputB.headSha)).toHaveLength(0);

        // Cancel only run A.
        controllerA.abort();
        expect(controllerA.signal.aborted).toBe(true);
        expect(controllerB.signal.aborted).toBe(false);

        const releaseStopped = () => {
          observedA!.deferred.resolve(stageResult(inputA, 'a-observed-late', 'blocking', true));
        };

        const releaseSibling = async () => {
          vi.setSystemTime(10_600);
          fixedB!.deferred.resolve(
            stageResult(
              inputB,
              siblingObserved ? 'b-fixed' : 'b-fallback-blocking',
              siblingObserved ? 'non_blocking' : 'blocking',
              false,
            ),
          );
          await flushMicrotasks();
          if (siblingObserved) {
            const [observedB] = callsFor(observedCalls, inputB.headSha);
            // Run B started at 10_250 with 1_500 ms (deadline 11_750); at 10_600, 1_150 ms remain.
            expect(observedB?.timeoutMs).toBe(1_150);
            expect(observedB?.signal).toBe(controllerB.signal);
            observedB!.deferred.resolve(
              stageResult(inputB, 'b-observed-blocking', 'blocking', true),
            );
          } else {
            expect(callsFor(observedCalls, inputB.headSha)).toHaveLength(0);
          }
        };

        if (order === 'stopped_first') {
          releaseStopped();
          await flushMicrotasks();
          await releaseSibling();
        } else {
          await releaseSibling();
          await flushMicrotasks();
          releaseStopped();
        }

        const [resultA, resultB] = await Promise.all([runA, runB]);

        expectStopped(resultA, inputA, 'cancelled');
        expectCompleted(
          resultB,
          inputB,
          siblingObserved ? 'b-observed-blocking' : 'b-fallback-blocking',
          'blocking',
          siblingObserved,
        );
        expect(callsFor(fixedCalls, inputA.headSha)).toHaveLength(1);
        expect(callsFor(observedCalls, inputA.headSha)).toHaveLength(1);
        expect(callsFor(fixedCalls, inputB.headSha)).toHaveLength(1);
        expect(callsFor(observedCalls, inputB.headSha)).toHaveLength(siblingObserved ? 1 : 0);
      },
    );

    it.each(['stopped_first', 'sibling_first'] as const)(
      'cancels run B in its fixed stage without affecting run A (%s)',
      async (order: ReleaseOrder) => {
        const inputA = makeInput('a', 'a', 103, '3');
        const inputB = makeInput('b', 'b', 204, '4');
        const controllerA = new AbortController();
        const controllerB = new AbortController();

        const runA = executeMockStageSequence(inputA, 1_200, controllerA.signal, true);
        await flushMicrotasks();
        const [fixedA] = callsFor(fixedCalls, inputA.headSha);
        expect(fixedA?.timeoutMs).toBe(1_200);

        // Advance run A into its observed stage at t = 10_300 (900 ms remaining).
        vi.setSystemTime(10_300);
        fixedA!.deferred.resolve(stageResult(inputA, 'a-fixed', 'non_blocking', false));
        await flushMicrotasks();
        const [observedA] = callsFor(observedCalls, inputA.headSha);
        expect(observedA?.timeoutMs).toBe(900);

        // Start run B while run A is paused in its observed stage.
        const runB = executeMockStageSequence(inputB, 1_500, controllerB.signal, siblingObserved);
        await flushMicrotasks();
        const [fixedB] = callsFor(fixedCalls, inputB.headSha);
        expect(fixedB?.timeoutMs).toBe(1_500);

        // Cancel only run B while it is still in its fixed stage.
        controllerB.abort();
        expect(controllerB.signal.aborted).toBe(true);
        expect(controllerA.signal.aborted).toBe(false);

        const releaseStopped = () => {
          fixedB!.deferred.resolve(stageResult(inputB, 'b-fixed-late', 'blocking', false));
        };
        const releaseSibling = () => {
          observedA!.deferred.resolve(stageResult(inputA, 'a-observed-blocking', 'blocking', true));
        };

        if (order === 'stopped_first') {
          releaseStopped();
          await flushMicrotasks();
          releaseSibling();
        } else {
          releaseSibling();
          await flushMicrotasks();
          releaseStopped();
        }

        const [resultA, resultB] = await Promise.all([runA, runB]);

        expectCompleted(resultA, inputA, 'a-observed-blocking', 'blocking', true);
        expectStopped(resultB, inputB, 'cancelled');
        expect(callsFor(observedCalls, inputB.headSha)).toHaveLength(0);
      },
    );

    it.each(['stopped_first', 'sibling_first'] as const)(
      'times out run A in its observed stage without affecting run B (%s)',
      async (order: ReleaseOrder) => {
        const inputA = makeInput('a', 'a', 105, '5');
        const inputB = makeInput('b', 'b', 206, '6');
        const controllerA = new AbortController();
        const controllerB = new AbortController();

        // Run A deadline: 10_000 + 1_000 = 11_000.
        const runA = executeMockStageSequence(inputA, 1_000, controllerA.signal, true);
        await flushMicrotasks();
        const [fixedA] = callsFor(fixedCalls, inputA.headSha);
        expect(fixedA?.timeoutMs).toBe(1_000);

        // Run A enters its observed stage at t = 10_200 (800 ms remaining).
        vi.setSystemTime(10_200);
        fixedA!.deferred.resolve(stageResult(inputA, 'a-fixed', 'non_blocking', false));
        await flushMicrotasks();
        const [observedA] = callsFor(observedCalls, inputA.headSha);
        expect(observedA?.timeoutMs).toBe(800);

        // Run B starts at t = 10_200 with timeoutMs = 1_500 (deadline 11_700).
        const runB = executeMockStageSequence(inputB, 1_500, controllerB.signal, siblingObserved);
        await flushMicrotasks();
        const [fixedB] = callsFor(fixedCalls, inputB.headSha);
        expect(fixedB?.timeoutMs).toBe(1_500);

        // Advance past run A's deadline (11_000) but before run B's deadline (11_700).
        vi.setSystemTime(11_050);

        const releaseStopped = () => {
          observedA!.deferred.resolve(stageResult(inputA, 'a-observed-late', 'blocking', true));
        };

        const releaseSibling = async () => {
          fixedB!.deferred.resolve(
            stageResult(
              inputB,
              siblingObserved ? 'b-fixed' : 'b-fallback-blocking',
              siblingObserved ? 'non_blocking' : 'blocking',
              false,
            ),
          );
          await flushMicrotasks();
          if (siblingObserved) {
            const [observedB] = callsFor(observedCalls, inputB.headSha);
            // Run B deadline is 11_700; at 11_050, 650 ms remain.
            expect(observedB?.timeoutMs).toBe(650);
            observedB!.deferred.resolve(
              stageResult(inputB, 'b-observed-blocking', 'blocking', true),
            );
          } else {
            expect(callsFor(observedCalls, inputB.headSha)).toHaveLength(0);
          }
        };

        if (order === 'stopped_first') {
          releaseStopped();
          await flushMicrotasks();
          await releaseSibling();
        } else {
          await releaseSibling();
          await flushMicrotasks();
          releaseStopped();
        }

        const [resultA, resultB] = await Promise.all([runA, runB]);

        expectStopped(resultA, inputA, 'timed_out');
        expectCompleted(
          resultB,
          inputB,
          siblingObserved ? 'b-observed-blocking' : 'b-fallback-blocking',
          'blocking',
          siblingObserved,
        );
        expect(controllerA.signal.aborted).toBe(false);
        expect(controllerB.signal.aborted).toBe(false);
        expect(callsFor(observedCalls, inputB.headSha)).toHaveLength(siblingObserved ? 1 : 0);
      },
    );

    it.each(['stopped_first', 'sibling_first'] as const)(
      'times out run B in its fixed stage without affecting run A (%s)',
      async (order: ReleaseOrder) => {
        const inputA = makeInput('a', 'a', 107, '7');
        const inputB = makeInput('b', 'b', 208, '8');
        const controllerA = new AbortController();
        const controllerB = new AbortController();

        // Run A deadline: 10_000 + 2_000 = 12_000.
        const runA = executeMockStageSequence(inputA, 2_000, controllerA.signal, true);
        await flushMicrotasks();
        const [fixedA] = callsFor(fixedCalls, inputA.headSha);
        expect(fixedA?.timeoutMs).toBe(2_000);

        // Run A enters its observed stage at t = 10_200 (1_800 ms remaining).
        vi.setSystemTime(10_200);
        fixedA!.deferred.resolve(stageResult(inputA, 'a-fixed', 'non_blocking', false));
        await flushMicrotasks();
        const [observedA] = callsFor(observedCalls, inputA.headSha);
        expect(observedA?.timeoutMs).toBe(1_800);

        // Run B starts at t = 10_200 with timeoutMs = 600 (deadline 10_800).
        const runB = executeMockStageSequence(inputB, 600, controllerB.signal, siblingObserved);
        await flushMicrotasks();
        const [fixedB] = callsFor(fixedCalls, inputB.headSha);
        expect(fixedB?.timeoutMs).toBe(600);

        // Advance past run B's deadline (10_800) but well before run A's deadline (12_000).
        vi.setSystemTime(10_800);

        const releaseStopped = () => {
          fixedB!.deferred.resolve(stageResult(inputB, 'b-fixed-late', 'blocking', false));
        };
        const releaseSibling = () => {
          observedA!.deferred.resolve(stageResult(inputA, 'a-observed-blocking', 'blocking', true));
        };

        if (order === 'stopped_first') {
          releaseStopped();
          await flushMicrotasks();
          releaseSibling();
        } else {
          releaseSibling();
          await flushMicrotasks();
          releaseStopped();
        }

        const [resultA, resultB] = await Promise.all([runA, runB]);

        expectCompleted(resultA, inputA, 'a-observed-blocking', 'blocking', true);
        expectStopped(resultB, inputB, 'timed_out');
        expect(callsFor(observedCalls, inputB.headSha)).toHaveLength(0);
        expect(controllerA.signal.aborted).toBe(false);
        expect(controllerB.signal.aborted).toBe(false);
      },
    );
  });
});
