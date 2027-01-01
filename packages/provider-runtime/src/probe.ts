import {
  normalizeProviderError,
  parseStructuredOutput,
  ProviderError,
  ProviderUsageSchema,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderUsage,
} from '@ctr/core';
import { z } from 'zod';
import { Operation } from './transport.js';

const SCHEMA = z.object({ verdict: z.literal('ok') });
const MAX_OUTPUT_TOKENS = 64;
const MAX_STREAM_BYTES = 65_536;
/** Bound iterator work independently of bytes, including empty text deltas. */
const MAX_STREAM_EVENTS = 65_536;

export interface ProviderCapabilityProbe {
  readonly profile: 'ctr-provider-text-json/v1';
  /** Caller must separately identify actual transport provenance; this is not a live attestation. */
  readonly evidence: 'adapter-invocation';
  readonly provider: string;
  readonly model: string;
  readonly checkedAt: string;
  readonly checks: readonly [
    'invalid_request_rejection',
    'pre_cancel_rejection',
    'structured_invoke',
    'stream_completion',
  ];
  readonly unsupported: readonly ['tool_calls'];
  readonly notExercised: readonly [
    'live_error_conditions',
    'cache_hit',
    'terms_eligibility',
    'retention',
  ];
  readonly usage: ProviderUsage;
}

/**
 * Explicit operator probe: four adapter operations, never called by construction,
 * import or ordinary invocation. A conforming adapter rejects the two negative
 * checks before transport; a faulty adapter may send all four operations.
 * Registry admission and budgeting must precede the probe.
 * Errors/cancellation do not produce a passing receipt or mutate the registry.
 */
export function probeProviderCapabilities(
  adapter: ProviderAdapter,
  model: string,
  signal?: AbortSignal,
): Promise<ProviderCapabilityProbe> {
  return runProbe(adapter, model, signal);
}

/** Completion includes pending adapter calls, iterator closure and reported adapter work. */
export function probeProviderCapabilitiesWithCompletion(
  adapter: ProviderAdapter,
  model: string,
  signal?: AbortSignal,
): { result: Promise<ProviderCapabilityProbe>; completion: Promise<void> } {
  const pending = new Set<Promise<unknown>>();
  const trackCompletion = (work: Promise<unknown>) => {
    pending.add(work);
    const forget = () => {
      pending.delete(work);
    };
    void work.then(forget, forget);
  };
  const result = runProbe(adapter, model, signal, trackCompletion);
  const drain = async () => {
    // Pending adapter calls can register cleanup before they settle.
    while (pending.size) await Promise.allSettled(pending);
  };
  return { result, completion: result.then(drain, drain) };
}

async function runProbe(
  adapter: ProviderAdapter,
  model: string,
  signal?: AbortSignal,
  trackCompletion?: ProviderCallOptions['trackCompletion'],
): Promise<ProviderCapabilityProbe> {
  let provider: string;
  let streaming: boolean;
  let structuredOutput: boolean;
  try {
    provider = adapter.provider;
    const capabilities = adapter.capabilities;
    streaming = capabilities.streaming;
    structuredOutput = capabilities.structuredOutput;
  } catch {
    throw new ProviderError({ provider: 'provider-probe', kind: 'invalid_request' });
  }
  if (
    !['mock', 'anthropic', 'vertex-anthropic', 'openai'].includes(provider) ||
    !streaming ||
    !structuredOutput ||
    typeof model !== 'string' ||
    !model.length ||
    model.length > 256 ||
    model.trim() !== model
  )
    throw new ProviderError({ provider: 'provider-probe', kind: 'invalid_request' });
  const operation = new Operation(signal, 30_000, provider, trackCompletion);
  const tracking = trackCompletion === undefined ? {} : { trackCompletion };
  const invalid = () => new ProviderError({ provider, kind: 'output_invalid' });
  const usage = (value: ProviderUsage): ProviderUsage => {
    const parsed = ProviderUsageSchema.safeParse(value);
    if (
      !parsed.success ||
      !Number.isSafeInteger(parsed.data.inputTokens) ||
      !Number.isSafeInteger(parsed.data.outputTokens) ||
      parsed.data.outputTokens > MAX_OUTPUT_TOKENS
    )
      throw invalid();
    return parsed.data;
  };
  const plain: ProviderRequest = Object.freeze({
    model,
    messages: Object.freeze([{ role: 'user' as const, content: 'Reply with the word ok.' }]),
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  });
  try {
    await operation.wait(async () => {
      try {
        await adapter.invoke(
          { ...plain, structuredOutput: { name: '', schema: SCHEMA } },
          { signal: operation.signal, ...tracking },
        );
      } catch (error) {
        if (error instanceof ProviderError && error.kind === 'invalid_request') return;
      }
      throw invalid();
    });
    await operation.wait(async () => {
      const cancelled = new AbortController();
      cancelled.abort();
      try {
        await adapter.invoke(plain, { signal: cancelled.signal, ...tracking });
      } catch (error) {
        if (error instanceof ProviderError && error.kind === 'cancelled') return;
      }
      throw invalid();
    });
    const response = await operation.wait(() =>
      adapter.invoke(
        {
          model,
          messages: [{ role: 'user', content: 'Return exactly this JSON: {"verdict":"ok"}.' }],
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          structuredOutput: { name: 'ctr_capability_probe', schema: SCHEMA },
        },
        { signal: operation.signal, ...tracking },
      ),
    );
    const responseProvider = response.provider;
    const responseModel = response.model;
    const responseFinishReason = response.finishReason;
    const responseText = response.text;
    const responseOutput: unknown = response.output;
    const responseUsage = response.usage;
    if (
      responseProvider !== provider ||
      responseModel !== model ||
      responseFinishReason !== 'stop' ||
      typeof responseText !== 'string' ||
      Buffer.byteLength(responseText) > MAX_STREAM_BYTES
    )
      throw invalid();
    const parsed = await operation.wait(() =>
      parseStructuredOutput(provider, SCHEMA, responseText),
    );
    const outputParsed = SCHEMA.safeParse(responseOutput);
    if (!outputParsed.success || outputParsed.data.verdict !== parsed.verdict) throw invalid();
    const invokedUsage = usage(responseUsage);
    const events = adapter.stream(plain, { signal: operation.signal, ...tracking });
    const stream = events[Symbol.asyncIterator]();
    let completed = false;
    let streamBytes = 0;
    let streamEvents = 0;
    let streamedUsage: ProviderUsage | undefined;
    try {
      while (true) {
        const next = await operation.wait(() => stream.next());
        if (next.done) break;
        streamEvents += 1;
        if (streamEvents > MAX_STREAM_EVENTS) throw invalid();
        const event = next.value;
        if (completed) throw invalid();
        if (event.type === 'text_delta') {
          if (typeof event.text !== 'string') throw invalid();
          streamBytes += Buffer.byteLength(event.text);
          if (streamBytes > MAX_STREAM_BYTES) throw invalid();
        } else if (event.type === 'completed') {
          if (event.finishReason !== 'stop') throw invalid();
          streamedUsage = usage(event.usage);
          completed = true;
        } else throw invalid();
      }
    } finally {
      // Close the adapter-owned request on failed contract/cancellation as well.
      operation.cleanup(() => stream.return?.());
    }
    if (!completed || !streamBytes || !streamedUsage) throw invalid();
    const inputTokens = invokedUsage.inputTokens + streamedUsage.inputTokens;
    const outputTokens = invokedUsage.outputTokens + streamedUsage.outputTokens;
    if (!Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(outputTokens)) throw invalid();
    operation.active();
    return {
      profile: 'ctr-provider-text-json/v1',
      evidence: 'adapter-invocation',
      provider,
      model,
      checkedAt: new Date().toISOString(),
      checks: [
        'invalid_request_rejection',
        'pre_cancel_rejection',
        'structured_invoke',
        'stream_completion',
      ],
      unsupported: ['tool_calls'],
      notExercised: ['live_error_conditions', 'cache_hit', 'terms_eligibility', 'retention'],
      usage: { inputTokens, outputTokens },
    };
  } catch (error) {
    operation.active();
    throw normalizeProviderError(provider, error);
  } finally {
    operation.close();
  }
}
