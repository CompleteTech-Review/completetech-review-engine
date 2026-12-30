import {
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderStreamEvent,
  type ProviderUsage,
} from '@ctr/core';
import { describe, expect, it } from 'vitest';
import {
  probeProviderCapabilities,
  probeProviderCapabilitiesWithCompletion,
  type ProviderCapabilityProbe,
} from '../src/probe.js';

const MODEL = 'synthetic-usage-model';
const MAX_OUTPUT_TOKENS = 64;
const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const HALF_FLOOR = Math.floor(MAX_SAFE / 2);
const HALF_CEIL = MAX_SAFE - HALF_FLOOR;
const RAW_INVOKE_SECRET = 'RAW_INVOKE_MODEL_TEXT_SENTINEL';
const RAW_STREAM_SECRET = 'RAW_STREAM_MODEL_TEXT_SENTINEL';

const VALID_USAGE: ProviderUsage = { inputTokens: 11, outputTokens: 7 };

interface SyntheticControls {
  invokeUsage: unknown;
  streamUsage: unknown;
  omitStreamCompletedUsage?: boolean;
  includeStreamSecret?: boolean;
  useMalformedInvokeText?: boolean;
}

interface SyntheticAdapter extends ProviderAdapter {
  readonly counts: {
    invalidRejections: number;
    preCancelRejections: number;
    structuredInvokes: number;
    streamsStarted: number;
    streamsClosed: number;
  };
  setControls: (next: Partial<SyntheticControls>) => void;
}

function createSyntheticAdapter(initial: Partial<SyntheticControls> = {}): SyntheticAdapter {
  let controls: SyntheticControls = {
    invokeUsage: VALID_USAGE,
    streamUsage: VALID_USAGE,
    omitStreamCompletedUsage: false,
    includeStreamSecret: true,
    useMalformedInvokeText: false,
    ...initial,
  };
  const counts = {
    invalidRejections: 0,
    preCancelRejections: 0,
    structuredInvokes: 0,
    streamsStarted: 0,
    streamsClosed: 0,
  };

  return {
    provider: 'mock',
    capabilities: { streaming: true, structuredOutput: true },
    counts,
    setControls(next) {
      controls = { ...controls, ...next };
    },
    async invoke<T>(request: ProviderRequest<T>, options?: ProviderCallOptions) {
      if (request.structuredOutput?.name === '') {
        counts.invalidRejections += 1;
        throw new ProviderError({ provider: 'mock', kind: 'invalid_request' });
      }
      if (options?.signal?.aborted) {
        counts.preCancelRejections += 1;
        throw new ProviderError({ provider: 'mock', kind: 'cancelled' });
      }
      counts.structuredInvokes += 1;
      const text = controls.useMalformedInvokeText
        ? `not-json ${RAW_INVOKE_SECRET}`
        : '{"verdict":"ok"}';
      return {
        provider: 'mock',
        model: request.model,
        text,
        output: { verdict: 'ok' } as T,
        finishReason: 'stop',
        usage: controls.invokeUsage as ProviderUsage,
      };
    },
    stream(
      _request: ProviderRequest,
      _options?: ProviderCallOptions,
    ): AsyncIterable<ProviderStreamEvent> {
      counts.streamsStarted += 1;
      return {
        async *[Symbol.asyncIterator]() {
          try {
            yield {
              type: 'text_delta',
              text: controls.includeStreamSecret ? RAW_STREAM_SECRET : 'ok',
            };
            const completedEvent = controls.omitStreamCompletedUsage
              ? { type: 'completed', finishReason: 'stop' }
              : {
                  type: 'completed',
                  finishReason: 'stop',
                  usage: controls.streamUsage,
                };
            yield completedEvent as ProviderStreamEvent;
          } finally {
            counts.streamsClosed += 1;
          }
        },
      };
    },
  };
}

function expectNoRawModelText(error: unknown) {
  expect(error).toBeInstanceOf(ProviderError);
  const providerError = error as ProviderError;
  const serialized = JSON.stringify({
    name: providerError.name,
    message: providerError.message,
    kind: providerError.kind,
    provider: providerError.provider,
    cause: providerError.cause,
    stack: providerError.stack,
  });
  expect(serialized).not.toContain(RAW_INVOKE_SECRET);
  expect(serialized).not.toContain(RAW_STREAM_SECRET);
  expect(providerError.message).not.toContain(RAW_INVOKE_SECRET);
  expect(providerError.message).not.toContain(RAW_STREAM_SECRET);
}

function expectSupportedProfile(receipt: ProviderCapabilityProbe, expectedUsage: ProviderUsage) {
  expect(receipt.profile).toBe('ctr-provider-text-json/v1');
  expect(receipt.evidence).toBe('adapter-invocation');
  expect(receipt.provider).toBe('mock');
  expect(receipt.model).toBe(MODEL);
  expect(receipt.checks).toEqual([
    'invalid_request_rejection',
    'pre_cancel_rejection',
    'structured_invoke',
    'stream_completion',
  ]);
  expect(receipt.unsupported).toEqual(['tool_calls']);
  expect(receipt.notExercised).toEqual([
    'live_error_conditions',
    'cache_hit',
    'terms_eligibility',
    'retention',
  ]);
  expect(receipt.usage).toEqual(expectedUsage);
  expect(Number.isSafeInteger(receipt.usage.inputTokens)).toBe(true);
  expect(Number.isSafeInteger(receipt.usage.outputTokens)).toBe(true);
}

async function expectSubsequentProbeSucceeds(adapter: SyntheticAdapter) {
  adapter.setControls({
    invokeUsage: { inputTokens: 13, outputTokens: 5 },
    streamUsage: { inputTokens: 17, outputTokens: 9 },
    omitStreamCompletedUsage: false,
    useMalformedInvokeText: false,
  });
  const receipt = await probeProviderCapabilities(adapter, MODEL);
  expectSupportedProfile(receipt, { inputTokens: 30, outputTokens: 14 });
}

const MALFORMED_USAGE_CASES: readonly [string, unknown][] = [
  ['undefined (missing usage object)', undefined],
  ['null', null],
  ['missing inputTokens', { outputTokens: 1 }],
  ['missing outputTokens', { inputTokens: 1 }],
  ['negative inputTokens', { inputTokens: -1, outputTokens: 1 }],
  ['negative outputTokens', { inputTokens: 1, outputTokens: -1 }],
  ['fractional inputTokens', { inputTokens: 1.5, outputTokens: 1 }],
  ['fractional outputTokens', { inputTokens: 1, outputTokens: 1.5 }],
  ['NaN inputTokens', { inputTokens: Number.NaN, outputTokens: 1 }],
  ['Infinity inputTokens', { inputTokens: Number.POSITIVE_INFINITY, outputTokens: 1 }],
  ['string inputTokens', { inputTokens: '1', outputTokens: 1 }],
  ['string outputTokens', { inputTokens: 1, outputTokens: '1' }],
  ['extra unknown property', { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 2 }],
  ['unsafe inputTokens component', { inputTokens: MAX_SAFE + 1, outputTokens: 1 }],
  ['outputTokens above MAX_OUTPUT_TOKENS', { inputTokens: 1, outputTokens: MAX_OUTPUT_TOKENS + 1 }],
];

describe('probeProviderCapabilities combined usage limits (offline)', () => {
  it('sums independent valid structured invocation and completed stream usage', async () => {
    const adapter = createSyntheticAdapter({
      invokeUsage: { inputTokens: 12, outputTokens: 3 },
      streamUsage: { inputTokens: 29, outputTokens: 8 },
    });
    const receipt = await probeProviderCapabilities(adapter, MODEL);
    expectSupportedProfile(receipt, { inputTokens: 41, outputTokens: 11 });
    expect(adapter.counts).toEqual({
      invalidRejections: 1,
      preCancelRejections: 1,
      structuredInvokes: 1,
      streamsStarted: 1,
      streamsClosed: 1,
    });
  });

  it('accepts zero usage components on both legs', async () => {
    const adapter = createSyntheticAdapter({
      invokeUsage: { inputTokens: 0, outputTokens: 0 },
      streamUsage: { inputTokens: 0, outputTokens: 0 },
    });
    const receipt = await probeProviderCapabilities(adapter, MODEL);
    expectSupportedProfile(receipt, { inputTokens: 0, outputTokens: 0 });
  });

  it('accepts the largest allowed component values and exact safe totals on each axis', async () => {
    const maxInputFromInvoke = createSyntheticAdapter({
      invokeUsage: { inputTokens: MAX_SAFE, outputTokens: MAX_OUTPUT_TOKENS },
      streamUsage: { inputTokens: 0, outputTokens: MAX_OUTPUT_TOKENS },
    });
    expectSupportedProfile(await probeProviderCapabilities(maxInputFromInvoke, MODEL), {
      inputTokens: MAX_SAFE,
      outputTokens: MAX_OUTPUT_TOKENS * 2,
    });

    const maxInputFromStream = createSyntheticAdapter({
      invokeUsage: { inputTokens: 0, outputTokens: MAX_OUTPUT_TOKENS },
      streamUsage: { inputTokens: MAX_SAFE, outputTokens: MAX_OUTPUT_TOKENS },
    });
    expectSupportedProfile(await probeProviderCapabilities(maxInputFromStream, MODEL), {
      inputTokens: MAX_SAFE,
      outputTokens: MAX_OUTPUT_TOKENS * 2,
    });

    const exactSplitSafeTotal = createSyntheticAdapter({
      invokeUsage: { inputTokens: HALF_FLOOR, outputTokens: MAX_OUTPUT_TOKENS },
      streamUsage: { inputTokens: HALF_CEIL, outputTokens: MAX_OUTPUT_TOKENS },
    });
    expectSupportedProfile(await probeProviderCapabilities(exactSplitSafeTotal, MODEL), {
      inputTokens: MAX_SAFE,
      outputTokens: MAX_OUTPUT_TOKENS * 2,
    });
  });

  it('rejects an unsafe combined inputTokens sum on either leg order and closes the stream', async () => {
    const cases: readonly [string, ProviderUsage, ProviderUsage][] = [
      [
        'MAX_SAFE_INTEGER + 1',
        { inputTokens: MAX_SAFE, outputTokens: 1 },
        { inputTokens: 1, outputTokens: 1 },
      ],
      [
        '1 + MAX_SAFE_INTEGER',
        { inputTokens: 1, outputTokens: 1 },
        { inputTokens: MAX_SAFE, outputTokens: 1 },
      ],
      [
        'HALF_CEIL + HALF_CEIL',
        { inputTokens: HALF_CEIL, outputTokens: MAX_OUTPUT_TOKENS },
        { inputTokens: HALF_CEIL, outputTokens: MAX_OUTPUT_TOKENS },
      ],
      [
        'MAX_SAFE_INTEGER + MAX_SAFE_INTEGER',
        { inputTokens: MAX_SAFE, outputTokens: 0 },
        { inputTokens: MAX_SAFE, outputTokens: 0 },
      ],
    ];

    for (const [, invokeUsage, streamUsage] of cases) {
      const adapter = createSyntheticAdapter({ invokeUsage, streamUsage });
      const { result, completion } = probeProviderCapabilitiesWithCompletion(adapter, MODEL);
      let caught: unknown;
      try {
        await result;
      } catch (error) {
        caught = error;
      }
      await completion;
      expect(caught).toMatchObject({ provider: 'mock', kind: 'output_invalid' });
      expectNoRawModelText(caught);
      expect(adapter.counts.invalidRejections).toBe(1);
      expect(adapter.counts.preCancelRejections).toBe(1);
      expect(adapter.counts.structuredInvokes).toBe(1);
      expect(adapter.counts.streamsStarted).toBe(1);
      expect(adapter.counts.streamsClosed).toBe(1);
      await expectSubsequentProbeSucceeds(adapter);
    }
  });

  it('cannot reach an unsafe combined outputTokens sum because each leg is capped at 64', async () => {
    const adapter = createSyntheticAdapter({
      invokeUsage: { inputTokens: 1, outputTokens: MAX_OUTPUT_TOKENS },
      streamUsage: { inputTokens: 1, outputTokens: MAX_OUTPUT_TOKENS },
    });
    const receipt = await probeProviderCapabilities(adapter, MODEL);
    expectSupportedProfile(receipt, {
      inputTokens: 2,
      outputTokens: MAX_OUTPUT_TOKENS * 2,
    });
    expect(receipt.usage.outputTokens).toBe(128);
    expect(receipt.usage.outputTokens).toBeLessThan(MAX_SAFE);
  });

  it.each(MALFORMED_USAGE_CASES)(
    'rejects malformed structured invocation usage: %s without starting the stream',
    async (_label, badUsage) => {
      const adapter = createSyntheticAdapter({
        invokeUsage: badUsage,
        streamUsage: VALID_USAGE,
      });
      let caught: unknown;
      try {
        await probeProviderCapabilities(adapter, MODEL);
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({ provider: 'mock', kind: 'output_invalid' });
      expectNoRawModelText(caught);
      expect(adapter.counts.invalidRejections).toBe(1);
      expect(adapter.counts.preCancelRejections).toBe(1);
      expect(adapter.counts.structuredInvokes).toBe(1);
      expect(adapter.counts.streamsStarted).toBe(0);
      expect(adapter.counts.streamsClosed).toBe(0);
      await expectSubsequentProbeSucceeds(adapter);
    },
  );

  it.each(MALFORMED_USAGE_CASES)(
    'rejects malformed completed stream usage: %s and closes the started stream',
    async (_label, badUsage) => {
      const adapter = createSyntheticAdapter({
        invokeUsage: VALID_USAGE,
        streamUsage: badUsage,
      });
      const { result, completion } = probeProviderCapabilitiesWithCompletion(adapter, MODEL);
      let caught: unknown;
      try {
        await result;
      } catch (error) {
        caught = error;
      }
      await completion;
      expect(caught).toMatchObject({ provider: 'mock', kind: 'output_invalid' });
      expectNoRawModelText(caught);
      expect(adapter.counts.invalidRejections).toBe(1);
      expect(adapter.counts.preCancelRejections).toBe(1);
      expect(adapter.counts.structuredInvokes).toBe(1);
      expect(adapter.counts.streamsStarted).toBe(1);
      expect(adapter.counts.streamsClosed).toBe(1);
      await expectSubsequentProbeSucceeds(adapter);
    },
  );

  it('rejects a completed stream event missing the usage field and closes the stream', async () => {
    const adapter = createSyntheticAdapter({
      invokeUsage: VALID_USAGE,
      omitStreamCompletedUsage: true,
    });
    const { result, completion } = probeProviderCapabilitiesWithCompletion(adapter, MODEL);
    let caught: unknown;
    try {
      await result;
    } catch (error) {
      caught = error;
    }
    await completion;
    expect(caught).toMatchObject({ provider: 'mock', kind: 'output_invalid' });
    expectNoRawModelText(caught);
    expect(adapter.counts.streamsStarted).toBe(1);
    expect(adapter.counts.streamsClosed).toBe(1);
    await expectSubsequentProbeSucceeds(adapter);
  });

  it('does not expose raw model text when structured invocation output fails validation', async () => {
    const adapter = createSyntheticAdapter({
      invokeUsage: VALID_USAGE,
      streamUsage: VALID_USAGE,
      useMalformedInvokeText: true,
    });
    let caught: unknown;
    try {
      await probeProviderCapabilities(adapter, MODEL);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ provider: 'mock', kind: 'output_invalid' });
    expectNoRawModelText(caught);
    expect(adapter.counts.streamsStarted).toBe(0);
    await expectSubsequentProbeSucceeds(adapter);
  });
});
