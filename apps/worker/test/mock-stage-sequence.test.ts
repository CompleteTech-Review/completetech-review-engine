import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewInput, MockStageResult } from '@ctr/review';

const stages = vi.hoisted(() => ({
  fixed: vi.fn(),
  observed: vi.fn(),
}));

vi.mock('@ctr/review', () => ({
  executeMockStage: stages.fixed,
  executeObservedMockStage: stages.observed,
}));

import { executeMockStageSequence } from '../src/mock-stage.js';

const input = { headSha: 'a'.repeat(40) } as ReviewInput;

function result(
  executionStatus: MockStageResult['executionStatus'] = 'completed',
  extra: Partial<MockStageResult> = {},
): MockStageResult {
  return {
    executionStatus,
    decision: executionStatus === 'completed' ? 'non_blocking' : 'incomplete',
    headSha: input.headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      ...(executionStatus === 'completed' ? { publication: { marker: 'first' } } : {}),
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

describe('executeMockStageSequence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    stages.fixed.mockReset();
    stages.observed.mockReset();
  });

  afterEach(() => vi.useRealTimers());

  it('gives the second stage only the remaining shared budget', async () => {
    stages.fixed.mockImplementation(async () => {
      vi.setSystemTime(10_350);
      return result();
    });
    stages.observed.mockResolvedValue(result());

    await executeMockStageSequence(input, 1_000, new AbortController().signal, true);

    expect(stages.fixed).toHaveBeenCalledWith(input, 1_000, expect.any(AbortSignal));
    expect(stages.observed).toHaveBeenCalledWith(input, 650, expect.any(AbortSignal));
  });

  it('keeps the unobserved path to one stage and preserves a substantive blocking decision', async () => {
    const blocking = result('completed', { decision: 'blocking' });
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

  it.each(['failed', 'cancelled'] as const)(
    'does not launch the second stage after a %s first stage',
    async (status) => {
      stages.fixed.mockResolvedValue(result(status));

      const actual = await executeMockStageSequence(
        input,
        1_000,
        new AbortController().signal,
        true,
      );

      expect(actual.executionStatus).toBe(status);
      expect(stages.observed).not.toHaveBeenCalled();
    },
  );

  it('does not return the first result when the second stage fails', async () => {
    const first = result();
    const failed = result('failed', {
      evidence: { model: 'ctr-mock/heuristic-v1', reason: 'execution_failed' },
    });
    stages.fixed.mockResolvedValue(first);
    stages.observed.mockResolvedValue(failed);

    const actual = await executeMockStageSequence(input, 1_000, new AbortController().signal, true);

    expect(actual).toBe(failed);
    expect(actual).not.toBe(first);
    expect(actual.evidence.publication).toBeUndefined();
  });

  it('turns a last stage completion after the deadline into a timeout without publication', async () => {
    const lastStage = deferred<MockStageResult>();
    stages.fixed.mockResolvedValue(result());
    stages.observed.mockReturnValue(lastStage.promise);

    const execution = executeMockStageSequence(input, 1_000, new AbortController().signal, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(stages.observed).toHaveBeenCalledTimes(1);
    vi.setSystemTime(11_001);
    lastStage.resolve(result());
    const actual = await execution;

    expect(actual).toMatchObject({ executionStatus: 'timed_out', decision: 'incomplete' });
    expect(actual.evidence).toMatchObject({ reason: 'deadline_exceeded' });
    expect(actual.evidence.publication).toBeUndefined();
  });

  it('turns a last stage completion after cancellation into cancellation without publication', async () => {
    const lastStage = deferred<MockStageResult>();
    const controller = new AbortController();
    stages.fixed.mockResolvedValue(result());
    stages.observed.mockReturnValue(lastStage.promise);

    const execution = executeMockStageSequence(input, 1_000, controller.signal, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(stages.observed).toHaveBeenCalledTimes(1);
    controller.abort();
    lastStage.resolve(result());
    const actual = await execution;

    expect(actual).toMatchObject({ executionStatus: 'cancelled', decision: 'incomplete' });
    expect(actual.evidence).toMatchObject({ reason: 'cancelled' });
    expect(actual.evidence.publication).toBeUndefined();
  });
});
