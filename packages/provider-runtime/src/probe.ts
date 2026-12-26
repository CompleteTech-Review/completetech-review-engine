import {
  normalizeProviderError,
  parseStructuredOutput,
  ProviderError,
  ProviderUsageSchema,
  type ProviderAdapter,
  type ProviderRequest,
  type ProviderUsage,
} from '@ctr/core';
import { z } from 'zod';
import { Operation, trackOperationCleanup } from './transport.js';

const SCHEMA = z.object({ verdict: z.literal('ok') });
const MAX_OUTPUT_TOKENS = 64;
const MAX_STREAM_BYTES = 65_536;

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
export async function probeProviderCapabilities(
  adapter: ProviderAdapter,
  model: string,
  signal?: AbortSignal,
): Promise<ProviderCapabilityProbe> {
  if (
    !adapter ||
    !['mock', 'anthropic', 'vertex-anthropic', 'openai'].includes(adapter.provider) ||
    !adapter.capabilities.streaming ||
    !adapter.capabilities.structuredOutput ||
    typeof model !== 'string' ||
    !model.length ||
    model.length > 256 ||
    model.trim() !== model
  )
    throw new ProviderError({ provider: 'provider-probe', kind: 'invalid_request' });
  const provider = adapter.provider;
  const operation = new Operation(signal, 30_000, provider);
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
          { signal: operation.signal },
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
        await adapter.invoke(plain, { signal: cancelled.signal });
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
        { signal: operation.signal },
      ),
    );
    if (
      response.provider !== provider ||
      response.model !== model ||
      response.finishReason !== 'stop' ||
      typeof response.text !== 'string' ||
      Buffer.byteLength(response.text) > MAX_STREAM_BYTES
    )
      throw invalid();
    const parsed = await operation.wait(() =>
      parseStructuredOutput(provider, SCHEMA, response.text),
    );
    if (!SCHEMA.safeParse(response.output).success || response.output?.verdict !== parsed.verdict)
      throw invalid();
    const invokedUsage = usage(response.usage);
    const stream = adapter.stream(plain, { signal: operation.signal })[Symbol.asyncIterator]();
    let completed = false;
    let streamBytes = 0;
    let streamedUsage: ProviderUsage | undefined;
    try {
      while (true) {
        const next = await operation.wait(() => stream.next());
        if (next.done) break;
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
      const closing = stream.return?.();
      if (closing) {
        trackOperationCleanup(operation.signal, closing);
        void closing.catch(() => {});
      }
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
