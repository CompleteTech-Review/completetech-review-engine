import { describe, expect, it } from 'vitest';
import { anthropicProtocol } from '../src/anthropic-protocol.js';
import {
  CacheObservationCoverageError,
  MAX_COMPLETED_INVOCATIONS,
  measureCacheObservationCoverage,
  type CacheObservationCoverageInput,
} from '../src/cache-observation-coverage.js';
import type { WireResult } from '../src/protocol.js';
import {
  RunCacheObservationError,
  type RunCacheObservation,
} from '../src/run-cache-observations.js';

const MODEL = 'claude-sonnet-canonical-fixture';

function decodedResponse(id: string, usage: Record<string, unknown>): WireResult {
  return anthropicProtocol.response(
    {
      type: 'message',
      role: 'assistant',
      id,
      model: MODEL,
      content: [{ type: 'text', text: 'answer' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 4, ...usage },
    },
    MODEL,
  );
}

function observation(
  runId: string,
  invocationId: string,
  result: Pick<WireResult, 'usage' | 'cacheUsage'>,
): RunCacheObservation {
  return {
    runId,
    invocationId,
    usage: result.usage,
    ...(result.cacheUsage === undefined ? {} : { cacheUsage: result.cacheUsage }),
  };
}

describe('measureCacheObservationCoverage', () => {
  it('returns zeroed coverage counts for empty inventory and observations', () => {
    expect(
      measureCacheObservationCoverage({
        runId: 'run_empty',
        completedInvocationIds: [],
        observations: [],
      }),
    ).toEqual({
      runId: 'run_empty',
      completedInvocationCount: 0,
      duplicateCompletedInvocationCount: 0,
      observedInvocationCount: 0,
      missingObservationCount: 0,
      replayedObservationCount: 0,
      positiveCacheReadCount: 0,
      zeroCacheReadCount: 0,
      unreportedCacheReadCount: 0,
      reportedCacheCreationCount: 0,
      unreportedCacheCreationCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
    });
  });

  it('reports missing observations when completed invocations lack final usage records', () => {
    const result = measureCacheObservationCoverage({
      runId: 'run_missing_all',
      completedInvocationIds: ['inv_1', 'inv_2'],
      observations: [],
    });

    expect(result).toEqual({
      runId: 'run_missing_all',
      completedInvocationCount: 2,
      duplicateCompletedInvocationCount: 0,
      observedInvocationCount: 0,
      missingObservationCount: 2,
      replayedObservationCount: 0,
      positiveCacheReadCount: 0,
      zeroCacheReadCount: 0,
      unreportedCacheReadCount: 0,
      reportedCacheCreationCount: 0,
      unreportedCacheCreationCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
    });
  });

  it('separates missing observations, positive reads, explicit zeros, and unreported read counters', () => {
    const positive = decodedResponse('msg_1', {
      cache_read_input_tokens: 8,
      cache_creation_input_tokens: 2,
    });
    const zeroRead = decodedResponse('msg_2', {
      cache_read_input_tokens: 0,
    });
    const creationOnly = decodedResponse('msg_3', {
      cache_creation_input_tokens: 5,
    });
    const unreported = decodedResponse('msg_4', {});

    const summary = measureCacheObservationCoverage({
      runId: 'run_partial',
      completedInvocationIds: ['inv_1', 'inv_2', 'inv_3', 'inv_4', 'inv_5'],
      observations: [
        observation('run_partial', 'inv_1', positive),
        observation('run_partial', 'inv_2', zeroRead),
        observation('run_partial', 'inv_3', creationOnly),
        observation('run_partial', 'inv_4', unreported),
      ],
    });

    expect(summary).toEqual({
      runId: 'run_partial',
      completedInvocationCount: 5,
      duplicateCompletedInvocationCount: 0,
      observedInvocationCount: 4,
      missingObservationCount: 1,
      replayedObservationCount: 0,
      positiveCacheReadCount: 1,
      zeroCacheReadCount: 1,
      unreportedCacheReadCount: 2,
      reportedCacheCreationCount: 2,
      unreportedCacheCreationCount: 2,
      inputTokens: 20 + 10 + 15 + 10,
      outputTokens: 16,
      cacheReadInputTokens: 8,
      cacheCreationInputTokens: 7,
    });
  });

  it('treats creation-only usage as unreported cache read rather than explicit zero', () => {
    const creationOnly = decodedResponse('msg_create', {
      cache_creation_input_tokens: 6,
    });

    const summary = measureCacheObservationCoverage({
      runId: 'run_creation',
      completedInvocationIds: ['inv_create'],
      observations: [observation('run_creation', 'inv_create', creationOnly)],
    });

    expect(summary.observedInvocationCount).toBe(1);
    expect(summary.missingObservationCount).toBe(0);
    expect(summary.positiveCacheReadCount).toBe(0);
    expect(summary.zeroCacheReadCount).toBe(0);
    expect(summary.unreportedCacheReadCount).toBe(1);
    expect(summary.reportedCacheCreationCount).toBe(1);
    expect(summary.unreportedCacheCreationCount).toBe(0);
    expect(summary.cacheCreationInputTokens).toBe(6);
    expect(summary.cacheReadInputTokens).toBe(0);
  });

  it('deduplicates repeated completed inventory entries and counts them separately', () => {
    const first = decodedResponse('msg_dup_1', { cache_read_input_tokens: 4 });
    const summary = measureCacheObservationCoverage({
      runId: 'run_dup_inv',
      completedInvocationIds: ['inv_1', 'inv_1', 'inv_2', 'inv_2', 'inv_2'],
      observations: [observation('run_dup_inv', 'inv_1', first)],
    });

    expect(summary.completedInvocationCount).toBe(2);
    expect(summary.duplicateCompletedInvocationCount).toBe(3);
    expect(summary.observedInvocationCount).toBe(1);
    expect(summary.missingObservationCount).toBe(1);
    expect(summary.positiveCacheReadCount).toBe(1);
  });

  it('handles out-of-order completions and identical replays', () => {
    const a = decodedResponse('msg_a', { cache_read_input_tokens: 3 });
    const b = decodedResponse('msg_b', { cache_read_input_tokens: 0 });
    const c = decodedResponse('msg_c', {});

    const obsA = observation('run_ooo', 'inv_a', a);
    const obsB = observation('run_ooo', 'inv_b', b);
    const obsC = observation('run_ooo', 'inv_c', c);

    const summary = measureCacheObservationCoverage({
      runId: 'run_ooo',
      completedInvocationIds: ['inv_c', 'inv_a', 'inv_b', 'inv_d'],
      observations: [
        obsB,
        {
          runId: 'run_ooo',
          invocationId: 'inv_a',
          usage: { ...a.usage },
          cacheUsage: { ...a.cacheUsage },
        },
        obsC,
        obsA,
        {
          runId: 'run_ooo',
          invocationId: 'inv_c',
          usage: { ...c.usage },
          cacheUsage: undefined,
        },
      ],
    });

    expect(summary).toEqual({
      runId: 'run_ooo',
      completedInvocationCount: 4,
      duplicateCompletedInvocationCount: 0,
      observedInvocationCount: 3,
      missingObservationCount: 1,
      replayedObservationCount: 2,
      positiveCacheReadCount: 1,
      zeroCacheReadCount: 1,
      unreportedCacheReadCount: 1,
      reportedCacheCreationCount: 0,
      unreportedCacheCreationCount: 3,
      inputTokens: 13 + 10 + 10,
      outputTokens: 12,
      cacheReadInputTokens: 3,
      cacheCreationInputTokens: 0,
    });
  });

  it('rejects observations for unexpected invocation IDs', () => {
    const known = decodedResponse('msg_known', { cache_read_input_tokens: 2 });
    const unexpected = decodedResponse('msg_unexpected', { cache_read_input_tokens: 5 });

    try {
      measureCacheObservationCoverage({
        runId: 'run_unexpected',
        completedInvocationIds: ['inv_known'],
        observations: [
          observation('run_unexpected', 'inv_known', known),
          observation('run_unexpected', 'inv_extra', unexpected),
        ],
      });
      expect.unreachable('expected unexpected_invocation error');
    } catch (error) {
      expect(error).toBeInstanceOf(CacheObservationCoverageError);
      expect((error as CacheObservationCoverageError).code).toBe('unexpected_invocation');
    }
  });

  it('rejects observations whose runId does not match the inventory runId', () => {
    const other = decodedResponse('msg_other', { cache_read_input_tokens: 1 });

    try {
      measureCacheObservationCoverage({
        runId: 'run_expected',
        completedInvocationIds: ['inv_1'],
        observations: [observation('run_other', 'inv_1', other)],
      });
      expect.unreachable('expected mixed_run error');
    } catch (error) {
      expect(error).toBeInstanceOf(CacheObservationCoverageError);
      expect((error as CacheObservationCoverageError).code).toBe('mixed_run');
    }
  });

  it('preserves replay conflict and token validation errors from run-cache-observations', () => {
    const conflict: CacheObservationCoverageInput = {
      runId: 'run_conflict',
      completedInvocationIds: ['inv_1'],
      observations: [
        {
          runId: 'run_conflict',
          invocationId: 'inv_1',
          usage: { inputTokens: 10, outputTokens: 4 },
          cacheUsage: { cacheReadInputTokens: 0 },
        },
        {
          runId: 'run_conflict',
          invocationId: 'inv_1',
          usage: { inputTokens: 10, outputTokens: 4 },
        },
      ],
    };

    try {
      measureCacheObservationCoverage(conflict);
      expect.unreachable('expected conflicting_duplicate error');
    } catch (error) {
      expect(error).toBeInstanceOf(RunCacheObservationError);
      expect((error as RunCacheObservationError).code).toBe('conflicting_duplicate');
    }

    const badTokens: CacheObservationCoverageInput = {
      runId: 'run_bad_tokens',
      completedInvocationIds: ['inv_1'],
      observations: [
        {
          runId: 'run_bad_tokens',
          invocationId: 'inv_1',
          usage: { inputTokens: 5, outputTokens: 1 },
          cacheUsage: { cacheReadInputTokens: 6 },
        },
      ],
    };

    try {
      measureCacheObservationCoverage(badTokens);
      expect.unreachable('expected invalid_usage error');
    } catch (error) {
      expect(error).toBeInstanceOf(RunCacheObservationError);
      expect((error as RunCacheObservationError).code).toBe('invalid_usage');
    }
  });

  it('rejects mixed run identities inside observations via run-cache-observations', () => {
    const a = decodedResponse('msg_a', {});
    const b = decodedResponse('msg_b', {});

    try {
      measureCacheObservationCoverage({
        runId: 'run_1',
        completedInvocationIds: ['inv_1', 'inv_2'],
        observations: [observation('run_1', 'inv_1', a), observation('run_2', 'inv_2', b)],
      });
      expect.unreachable('expected mixed_run error');
    } catch (error) {
      expect(error).toBeInstanceOf(RunCacheObservationError);
      expect((error as RunCacheObservationError).code).toBe('mixed_run');
    }
  });

  it('rejects oversized completedInvocationIds even with duplicates', () => {
    const oversized = Array.from({ length: MAX_COMPLETED_INVOCATIONS + 1 }, () => 'inv_1');

    try {
      measureCacheObservationCoverage({
        runId: 'run_big',
        completedInvocationIds: oversized,
        observations: [],
      });
      expect.unreachable('expected too_many_invocations error');
    } catch (error) {
      expect(error).toBeInstanceOf(CacheObservationCoverageError);
      expect((error as CacheObservationCoverageError).code).toBe('too_many_invocations');
    }
  });

  it('rejects invalid input shape, unexpected fields, and invalid identities', () => {
    const invalidInputs: unknown[] = [
      null,
      'not-an-object',
      [],
      { runId: 'run_1', completedInvocationIds: [], observations: [], extra: true },
      { runId: '', completedInvocationIds: [], observations: [] },
      { runId: ' run_1', completedInvocationIds: [], observations: [] },
      { runId: 'run_1\n', completedInvocationIds: [], observations: [] },
      { runId: 'r'.repeat(257), completedInvocationIds: [], observations: [] },
      { runId: 'run_1', completedInvocationIds: 'inv_1', observations: [] },
      { runId: 'run_1', completedInvocationIds: [''], observations: [] },
      { runId: 'run_1', completedInvocationIds: [' inv_1'], observations: [] },
      { runId: 'run_1', completedInvocationIds: ['inv_1\t'], observations: [] },
      { runId: 'run_1', completedInvocationIds: ['i'.repeat(257)], observations: [] },
      { runId: 'run_1', completedInvocationIds: [123], observations: [] },
    ];

    for (const input of invalidInputs) {
      try {
        measureCacheObservationCoverage(input as CacheObservationCoverageInput);
        expect.unreachable('expected invalid_input error');
      } catch (error) {
        expect(error).toBeInstanceOf(CacheObservationCoverageError);
        expect((error as CacheObservationCoverageError).code).toBe('invalid_input');
      }
    }
  });

  it('does not mutate inputs or select a hit-rate denominator', () => {
    const decoded = decodedResponse('msg_freeze', { cache_read_input_tokens: 4 });
    const completedInvocationIds = Object.freeze(['inv_1', 'inv_2']);
    const observations = Object.freeze([
      Object.freeze({
        runId: 'run_freeze',
        invocationId: 'inv_1',
        usage: Object.freeze({ ...decoded.usage }),
        cacheUsage: Object.freeze({ ...decoded.cacheUsage }),
      }),
    ]);

    const summary = measureCacheObservationCoverage(
      Object.freeze({
        runId: 'run_freeze',
        completedInvocationIds,
        observations,
      }),
    );

    expect(summary.completedInvocationCount).toBe(2);
    expect(summary.observedInvocationCount).toBe(1);
    expect(summary.missingObservationCount).toBe(1);
    expect('cacheHitRate' in summary).toBe(false);
    expect('hitRate' in summary).toBe(false);
    expect('denominator' in summary).toBe(false);
  });
});
