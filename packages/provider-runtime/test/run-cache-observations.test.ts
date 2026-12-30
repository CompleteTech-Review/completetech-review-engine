import { describe, expect, it } from 'vitest';
import { anthropicProtocol } from '../src/anthropic-protocol.js';
import type { WireResult, WireStream } from '../src/protocol.js';
import {
  MAX_RUN_CACHE_OBSERVATIONS,
  RunCacheObservationError,
  reduceRunCacheObservations,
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

function sendEvent(stream: WireStream, type: string, data: Record<string, unknown> = {}) {
  return stream.accept(type, { type, ...data });
}

function decodedStream(
  id: string,
  initialUsage: Record<string, unknown>,
  deltaUsage: Record<string, unknown> = {},
): WireResult {
  const stream = anthropicProtocol.stream(MODEL);
  sendEvent(stream, 'message_start', {
    message: {
      type: 'message',
      role: 'assistant',
      id,
      model: MODEL,
      content: [],
      stop_reason: null,
      usage: { input_tokens: 10, output_tokens: 0, ...initialUsage },
    },
  });
  sendEvent(stream, 'content_block_start', {
    index: 0,
    content_block: { type: 'text', text: 'answer' },
  });
  sendEvent(stream, 'content_block_stop', { index: 0 });
  sendEvent(stream, 'message_delta', {
    delta: { stop_reason: 'end_turn' },
    usage: { output_tokens: 4, ...deltaUsage },
  });
  const completed = sendEvent(stream, 'message_stop').completed;
  stream.finish();
  if (!completed) throw new Error('expected completed stream result');
  return completed;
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

describe('reduceRunCacheObservations', () => {
  it('returns zeroed counts and null runId for an empty observation list', () => {
    expect(reduceRunCacheObservations([])).toEqual({
      runId: null,
      invocationCount: 0,
      replayedCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      positiveCacheReadCount: 0,
      zeroCacheReadCount: 0,
      unreportedCacheReadCount: 0,
      reportedCacheCreationCount: 0,
      unreportedCacheCreationCount: 0,
    });
  });

  it('reduces decoded ordinary and streamed synthetic responses with missing components', () => {
    const ordinaryBoth = decodedResponse('msg_1', {
      cache_read_input_tokens: 7,
      cache_creation_input_tokens: 3,
    });
    const ordinaryZeroRead = decodedResponse('msg_2', {
      cache_read_input_tokens: 0,
    });
    const ordinaryCreationOnly = decodedResponse('msg_3', {
      cache_creation_input_tokens: 5,
    });
    const ordinaryUnreported = decodedResponse('msg_4', {});
    const streamedPartial = decodedStream(
      'msg_5',
      { cache_read_input_tokens: 0 },
      { cache_read_input_tokens: 6, cache_creation_input_tokens: 2 },
    );

    expect(
      reduceRunCacheObservations([
        observation('run_1', 'inv_1', ordinaryBoth),
        observation('run_1', 'inv_2', ordinaryZeroRead),
        observation('run_1', 'inv_3', ordinaryCreationOnly),
        observation('run_1', 'inv_4', ordinaryUnreported),
        observation('run_1', 'inv_5', streamedPartial),
      ]),
    ).toEqual({
      runId: 'run_1',
      invocationCount: 5,
      replayedCount: 0,
      inputTokens: 20 + 10 + 15 + 10 + 18,
      outputTokens: 20,
      cacheReadInputTokens: 13,
      cacheCreationInputTokens: 10,
      positiveCacheReadCount: 2,
      zeroCacheReadCount: 1,
      unreportedCacheReadCount: 2,
      reportedCacheCreationCount: 3,
      unreportedCacheCreationCount: 2,
    });
  });

  it('counts identical replays once without double-summing tokens or counts', () => {
    const first = decodedResponse('msg_replay_1', {
      cache_read_input_tokens: 4,
      cache_creation_input_tokens: 2,
    });
    const second = decodedResponse('msg_replay_2', {});

    const obs1 = observation('run_1', 'inv_1', first);
    const obs2 = observation('run_1', 'inv_2', second);

    expect(
      reduceRunCacheObservations([
        obs1,
        {
          runId: 'run_1',
          invocationId: 'inv_1',
          usage: { ...first.usage },
          cacheUsage: { ...first.cacheUsage },
        },
        obs2,
        {
          runId: 'run_1',
          invocationId: 'inv_2',
          usage: { ...second.usage },
          cacheUsage: undefined,
        },
      ]),
    ).toEqual({
      runId: 'run_1',
      invocationCount: 2,
      replayedCount: 2,
      inputTokens: 26,
      outputTokens: 8,
      cacheReadInputTokens: 4,
      cacheCreationInputTokens: 2,
      positiveCacheReadCount: 1,
      zeroCacheReadCount: 0,
      unreportedCacheReadCount: 1,
      reportedCacheCreationCount: 1,
      unreportedCacheCreationCount: 1,
    });
  });

  it('rejects mixed run identities', () => {
    const a = decodedResponse('msg_a', { cache_read_input_tokens: 2 });
    const b = decodedResponse('msg_b', { cache_read_input_tokens: 3 });

    expect(() =>
      reduceRunCacheObservations([
        observation('run_1', 'inv_1', a),
        observation('run_2', 'inv_2', b),
      ]),
    ).toThrowError(RunCacheObservationError);

    try {
      reduceRunCacheObservations([
        observation('run_1', 'inv_1', a),
        observation('run_2', 'inv_2', b),
      ]);
      expect.unreachable('expected mixed run error');
    } catch (error) {
      expect(error).toBeInstanceOf(RunCacheObservationError);
      expect((error as RunCacheObservationError).code).toBe('mixed_run');
    }
  });

  it.each([
    [
      'different read count',
      { inputTokens: 15, outputTokens: 4 },
      { cacheReadInputTokens: 5 },
      { inputTokens: 15, outputTokens: 4 },
      { cacheReadInputTokens: 4 },
    ],
    [
      'reported zero vs unreported read',
      { inputTokens: 10, outputTokens: 4 },
      { cacheReadInputTokens: 0 },
      { inputTokens: 10, outputTokens: 4 },
      undefined,
    ],
    [
      'reported zero vs unreported creation',
      { inputTokens: 10, outputTokens: 4 },
      { cacheCreationInputTokens: 0 },
      { inputTokens: 10, outputTokens: 4 },
      {},
    ],
    [
      'different outputTokens',
      { inputTokens: 10, outputTokens: 4 },
      undefined,
      { inputTokens: 10, outputTokens: 5 },
      undefined,
    ],
  ])('rejects conflicting duplicate for %s', (_label, u1, c1, u2, c2) => {
    const input: RunCacheObservation[] = [
      { runId: 'run_1', invocationId: 'inv_1', usage: u1, ...(c1 ? { cacheUsage: c1 } : {}) },
      { runId: 'run_1', invocationId: 'inv_1', usage: u2, ...(c2 ? { cacheUsage: c2 } : {}) },
    ];
    expect(() => reduceRunCacheObservations(input)).toThrowError(RunCacheObservationError);
    try {
      reduceRunCacheObservations(input);
      expect.unreachable('expected conflicting duplicate error');
    } catch (error) {
      expect(error).toBeInstanceOf(RunCacheObservationError);
      expect((error as RunCacheObservationError).code).toBe('conflicting_duplicate');
    }
  });

  it('rejects lists exceeding MAX_RUN_CACHE_OBSERVATIONS even if entries are identical replays', () => {
    const sample = observation('run_1', 'inv_1', decodedResponse('msg_bound', {}));
    const oversized = Array.from({ length: MAX_RUN_CACHE_OBSERVATIONS + 1 }, () => sample);
    try {
      reduceRunCacheObservations(oversized);
      expect.unreachable('expected too_many_observations error');
    } catch (error) {
      expect(error).toBeInstanceOf(RunCacheObservationError);
      expect((error as RunCacheObservationError).code).toBe('too_many_observations');
    }
  });

  it('rejects unsafe integer totals for input, output, cache read, and cache creation tokens', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const cases: RunCacheObservation[][] = [
      [
        { runId: 'run_1', invocationId: 'inv_1', usage: { inputTokens: max, outputTokens: 0 } },
        { runId: 'run_1', invocationId: 'inv_2', usage: { inputTokens: 1, outputTokens: 0 } },
      ],
      [
        { runId: 'run_1', invocationId: 'inv_1', usage: { inputTokens: 0, outputTokens: max } },
        { runId: 'run_1', invocationId: 'inv_2', usage: { inputTokens: 0, outputTokens: 1 } },
      ],
      [
        {
          runId: 'run_1',
          invocationId: 'inv_1',
          usage: { inputTokens: max, outputTokens: 0 },
          cacheUsage: { cacheReadInputTokens: max },
        },
        {
          runId: 'run_1',
          invocationId: 'inv_2',
          usage: { inputTokens: 1, outputTokens: 0 },
          cacheUsage: { cacheReadInputTokens: 1 },
        },
      ],
      [
        {
          runId: 'run_1',
          invocationId: 'inv_1',
          usage: { inputTokens: max, outputTokens: 0 },
          cacheUsage: { cacheCreationInputTokens: max },
        },
        {
          runId: 'run_1',
          invocationId: 'inv_2',
          usage: { inputTokens: 1, outputTokens: 0 },
          cacheUsage: { cacheCreationInputTokens: 1 },
        },
      ],
    ];

    for (const input of cases) {
      try {
        reduceRunCacheObservations(input);
        expect.unreachable('expected unsafe_total error');
      } catch (error) {
        expect(error).toBeInstanceOf(RunCacheObservationError);
        expect((error as RunCacheObservationError).code).toBe('unsafe_total');
      }
    }
  });

  it('rejects cache components exceeding inputTokens or invalid token counts', () => {
    const cases: unknown[] = [
      [
        {
          runId: 'run_1',
          invocationId: 'inv_1',
          usage: { inputTokens: 5, outputTokens: 1 },
          cacheUsage: { cacheReadInputTokens: 4, cacheCreationInputTokens: 2 },
        },
      ],
      [
        {
          runId: 'run_1',
          invocationId: 'inv_1',
          usage: { inputTokens: -1, outputTokens: 1 },
        },
      ],
      [
        {
          runId: 'run_1',
          invocationId: 'inv_1',
          usage: { inputTokens: 5, outputTokens: 1.5 },
        },
      ],
      [
        {
          runId: 'run_1',
          invocationId: 'inv_1',
          usage: { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1 },
          cacheUsage: {
            cacheReadInputTokens: Number.MAX_SAFE_INTEGER,
            cacheCreationInputTokens: 1,
          },
        },
      ],
    ];

    for (const input of cases) {
      expect(() => reduceRunCacheObservations(input as RunCacheObservation[])).toThrowError(
        RunCacheObservationError,
      );
    }
  });

  it('rejects invalid identities and unexpected non-usage fields', () => {
    const valid = decodedResponse('msg_ok', {});
    const invalidInputs: unknown[] = [
      'not-an-array',
      [{ runId: '', invocationId: 'inv_1', usage: valid.usage }],
      [{ runId: ' run_1', invocationId: 'inv_1', usage: valid.usage }],
      [{ runId: 'run_1', invocationId: 'inv_1\n', usage: valid.usage }],
      [{ runId: 'r'.repeat(257), invocationId: 'inv_1', usage: valid.usage }],
      [
        {
          runId: 'run_1',
          invocationId: 'inv_1',
          usage: valid.usage,
          text: valid.text,
          finishReason: valid.finishReason,
        },
      ],
      [
        {
          runId: 'run_1',
          invocationId: 'inv_1',
          usage: { inputTokens: 10, outputTokens: 4, extra: 1 },
        },
      ],
      [
        {
          runId: 'run_1',
          invocationId: 'inv_1',
          usage: { inputTokens: 10, outputTokens: 4 },
          cacheUsage: { cacheReadInputTokens: 1, extra: 1 },
        },
      ],
    ];

    for (const input of invalidInputs) {
      expect(() => reduceRunCacheObservations(input as RunCacheObservation[])).toThrowError(
        RunCacheObservationError,
      );
    }
  });

  it('does not mutate input observations', () => {
    const decoded = decodedResponse('msg_freeze', {
      cache_read_input_tokens: 3,
      cache_creation_input_tokens: 1,
    });
    const entry = Object.freeze({
      runId: 'run_1',
      invocationId: 'inv_1',
      usage: Object.freeze({ ...decoded.usage }),
      cacheUsage: Object.freeze({ ...decoded.cacheUsage }),
    });
    const list = Object.freeze([entry]);

    const summary = reduceRunCacheObservations(list);
    expect(summary.cacheReadInputTokens).toBe(3);
    expect(summary.cacheCreationInputTokens).toBe(1);
    expect(summary.positiveCacheReadCount).toBe(1);
  });
});
