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

const input = { headSha: 'b'.repeat(40) } as ReviewInput;

function stageResult(
  executionStatus: MockStageResult['executionStatus'] = 'completed',
  extra: Partial<MockStageResult> = {},
): MockStageResult {
  return {
    executionStatus,
    decision: executionStatus === 'completed' ? 'non_blocking' : 'incomplete',
    headSha: input.headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      ...(executionStatus === 'completed' ? { publication: { marker: 'stage' } } : {}),
    },
    ...extra,
  } as MockStageResult;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('executeMockStageSequence clock enforcement', () => {
  let wallMs = 10_000;
  let monotonicMs = 500;

  beforeEach(() => {
    wallMs = 10_000;
    monotonicMs = 500;
    vi.spyOn(Date, 'now').mockImplementation(() => wallMs);
    vi.spyOn(performance, 'now').mockImplementation(() => monotonicMs);
    stages.fixed.mockReset();
    stages.observed.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('caps the second stage by monotonic budget when the wall clock jumps backward', async () => {
    stages.fixed.mockImplementation(async () => {
      wallMs = 9_000;
      monotonicMs = 850.8;
      return stageResult();
    });
    stages.observed.mockResolvedValue(stageResult());

    await executeMockStageSequence(input, 1_000, new AbortController().signal, true);

    expect(stages.fixed).toHaveBeenCalledWith(input, 1_000, expect.any(AbortSignal));
    expect(stages.observed).toHaveBeenCalledWith(input, 649, expect.any(AbortSignal));
  });

  it('still respects the wall-clock cutoff when the wall clock jumps forward', async () => {
    stages.fixed.mockImplementation(async () => {
      wallMs = 10_750.7;
      monotonicMs = 600;
      return stageResult();
    });
    stages.observed.mockResolvedValue(stageResult());

    await executeMockStageSequence(input, 1_000, new AbortController().signal, true);

    expect(stages.fixed).toHaveBeenCalledWith(input, 1_000, expect.any(AbortSignal));
    expect(stages.observed).toHaveBeenCalledWith(input, 249, expect.any(AbortSignal));
  });

  it('does not start the second stage when a forward wall-clock jump exhausts the budget', async () => {
    stages.fixed.mockImplementation(async () => {
      wallMs = 11_000;
      monotonicMs = 600;
      return stageResult();
    });

    const actual = await executeMockStageSequence(input, 1_000, new AbortController().signal, true);

    expect(actual).toMatchObject({ executionStatus: 'timed_out', decision: 'incomplete' });
    expect(actual.evidence).toMatchObject({ reason: 'deadline_exceeded' });
    expect(actual.evidence.publication).toBeUndefined();
    expect(stages.observed).not.toHaveBeenCalled();
  });

  it('returns incomplete without publication when the final stage completes exactly at monotonic exhaustion despite a backward wall jump', async () => {
    const lastStage = deferred<MockStageResult>();
    stages.fixed.mockResolvedValue(stageResult());
    stages.observed.mockReturnValue(lastStage.promise);

    const execution = executeMockStageSequence(input, 1_000, new AbortController().signal, true);
    await Promise.resolve();
    expect(stages.observed).toHaveBeenCalledTimes(1);

    wallMs = 8_000;
    monotonicMs = 1_500;
    lastStage.resolve(stageResult());
    const actual = await execution;

    expect(actual).toMatchObject({ executionStatus: 'timed_out', decision: 'incomplete' });
    expect(actual.evidence).toMatchObject({ reason: 'deadline_exceeded' });
    expect(actual.evidence.publication).toBeUndefined();
  });

  it('returns incomplete without publication when the final stage completes exactly at wall-clock exhaustion', async () => {
    const lastStage = deferred<MockStageResult>();
    stages.fixed.mockResolvedValue(stageResult());
    stages.observed.mockReturnValue(lastStage.promise);

    const execution = executeMockStageSequence(input, 1_000, new AbortController().signal, true);
    await Promise.resolve();
    expect(stages.observed).toHaveBeenCalledTimes(1);

    wallMs = 11_000;
    monotonicMs = 900;
    lastStage.resolve(stageResult());
    const actual = await execution;

    expect(actual).toMatchObject({ executionStatus: 'timed_out', decision: 'incomplete' });
    expect(actual.evidence).toMatchObject({ reason: 'deadline_exceeded' });
    expect(actual.evidence.publication).toBeUndefined();
  });

  it('gives cancellation precedence over exhausted monotonic and wall clocks', async () => {
    const lastStage = deferred<MockStageResult>();
    const controller = new AbortController();
    stages.fixed.mockResolvedValue(stageResult());
    stages.observed.mockReturnValue(lastStage.promise);

    const execution = executeMockStageSequence(input, 1_000, controller.signal, true);
    await Promise.resolve();
    wallMs = 12_000;
    monotonicMs = 2_500;
    controller.abort();
    lastStage.resolve(stageResult());
    const actual = await execution;

    expect(actual).toMatchObject({ executionStatus: 'cancelled', decision: 'incomplete' });
    expect(actual.evidence).toMatchObject({ reason: 'cancelled' });
    expect(actual.evidence.publication).toBeUndefined();
  });

  it('preserves the 10-second per-stage ceiling when shared budget is larger', async () => {
    stages.fixed.mockImplementation(async () => {
      wallMs = 12_000;
      monotonicMs = 3_500;
      return stageResult();
    });
    stages.observed.mockResolvedValue(stageResult());

    await executeMockStageSequence(input, 25_000, new AbortController().signal, true);

    expect(stages.fixed).toHaveBeenCalledWith(input, 10_000, expect.any(AbortSignal));
    expect(stages.observed).toHaveBeenCalledWith(input, 10_000, expect.any(AbortSignal));
  });

  it('keeps the single-stage default and preserves a blocking final decision', async () => {
    const blocking = stageResult('completed', { decision: 'blocking' });
    stages.fixed.mockResolvedValue(blocking);

    const actual = await executeMockStageSequence(
      input,
      1_000,
      new AbortController().signal,
      false,
    );

    expect(actual).toBe(blocking);
    expect(actual.decision).toBe('blocking');
    expect(stages.fixed).toHaveBeenCalledTimes(1);
    expect(stages.observed).not.toHaveBeenCalled();
  });

  it('preserves a blocking final decision on the two-stage path within budget', async () => {
    const blocking = stageResult('completed', { decision: 'blocking' });
    stages.fixed.mockImplementation(async () => {
      wallMs = 10_200;
      monotonicMs = 700;
      return stageResult();
    });
    stages.observed.mockResolvedValue(blocking);

    const actual = await executeMockStageSequence(input, 1_000, new AbortController().signal, true);

    expect(actual).toBe(blocking);
    expect(actual.decision).toBe('blocking');
  });

  it('stops after a first-stage failure without launching the second stage', async () => {
    const failed = stageResult('failed', {
      evidence: { model: 'ctr-mock/heuristic-v1', reason: 'execution_failed' },
    });
    stages.fixed.mockResolvedValue(failed);

    const actual = await executeMockStageSequence(input, 1_000, new AbortController().signal, true);

    expect(actual).toBe(failed);
    expect(actual.executionStatus).toBe('failed');
    expect(actual.evidence.publication).toBeUndefined();
    expect(stages.observed).not.toHaveBeenCalled();
  });
});
