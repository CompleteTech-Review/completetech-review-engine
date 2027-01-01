import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CompatibleInvokeAdapter } from '../src/compatible-invoke-adapter.js';
import { createRunCacheObservationHandoff } from '../src/cache-observation-handoff.js';
import { reduceRunCacheObservations } from '../src/run-cache-observations.js';
import { defineOpenAICompatibleProfile } from '../src/openai-compatible-codec.js';

const profile = defineOpenAICompatibleProfile({
  family: 'vllm',
  model: 'fixture-model',
  responseModel: 'fixture-model',
  outputTokenField: 'max_tokens',
  structuredOutput: 'json_schema',
});
const request = {
  model: 'fixture-model',
  messages: [{ role: 'user' as const, content: 'private prompt text' }],
  maxOutputTokens: 8,
};
const response = (cached?: number, content = 'safe response') => ({
  id: 'completion-fixture',
  object: 'chat.completion',
  created: 1,
  model: 'fixture-model',
  choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: {
    prompt_tokens: 10,
    completion_tokens: 2,
    total_tokens: 12,
    ...(cached === undefined ? {} : { prompt_tokens_details: { cached_tokens: cached } }),
  },
});
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const makeAdapter = (payload: unknown) =>
  new CompatibleInvokeAdapter({ profile, exchange: async () => bytes(payload) });

describe('compatible cache read observations', () => {
  it('retains absent, zero, partial and full validated counts without changing input usage', async () => {
    const cases: Array<[number | undefined, number | undefined]> = [
      [undefined, undefined],
      [0, 0],
      [4, 4],
      [10, 10],
    ];
    const handoffs = [];
    for (const [cached, expected] of cases) {
      const handoff = createRunCacheObservationHandoff('run_counts', `inv_${handoffs.length}`);
      const result = await makeAdapter(response(cached)).invoke(request, {
        runCacheObservation: handoff,
      });
      expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 2 });
      expect(result).not.toHaveProperty('cacheUsage');
      expect(handoff.observations[0]?.cacheUsage).toEqual(
        expected === undefined ? undefined : { cacheReadInputTokens: expected },
      );
      expect(JSON.stringify(handoff.observations)).not.toContain('private prompt text');
      expect(JSON.stringify(handoff.observations)).not.toContain('safe response');
      handoffs.push(handoff);
    }
    const summary = reduceRunCacheObservations(handoffs.flatMap((item) => item.observations));
    expect(summary).toMatchObject({
      invocationCount: 4,
      inputTokens: 40,
      outputTokens: 8,
      cacheReadInputTokens: 14,
      positiveCacheReadCount: 2,
      zeroCacheReadCount: 1,
      unreportedCacheReadCount: 1,
    });
    expect(
      reduceRunCacheObservations([...handoffs[2]!.observations, ...handoffs[2]!.observations])
        .replayedCount,
    ).toBe(1);
    expect(handoffs.map((item) => item.observations[0]?.invocationId)).toEqual([
      'inv_0',
      'inv_1',
      'inv_2',
      'inv_3',
    ]);
  });

  it('does not capture excessive counts or invalid structured output', async () => {
    const excessive = createRunCacheObservationHandoff('run_bad', 'inv_excess');
    await expect(
      makeAdapter(response(11)).invoke(request, { runCacheObservation: excessive }),
    ).rejects.toBeDefined();
    expect(excessive.observations).toEqual([]);

    const invalidStructured = createRunCacheObservationHandoff('run_bad', 'inv_schema');
    await expect(
      makeAdapter(response(5, '{"ok":"no"}')).invoke(
        { ...request, structuredOutput: { name: 'answer', schema: z.object({ ok: z.boolean() }) } },
        { runCacheObservation: invalidStructured },
      ),
    ).rejects.toBeDefined();
    expect(invalidStructured.observations).toEqual([]);
  });

  it('does not capture a cancelled invocation', async () => {
    const handoff = createRunCacheObservationHandoff('run_cancel', 'inv_cancel');
    const controller = new AbortController();
    const adapter = new CompatibleInvokeAdapter({
      profile,
      exchange: async (_body, signal) => {
        controller.abort();
        signal.throwIfAborted();
        return bytes(response(3));
      },
    });
    await expect(
      adapter.invoke(request, { signal: controller.signal, runCacheObservation: handoff }),
    ).rejects.toBeDefined();
    expect(handoff.observations).toEqual([]);
  });
});
