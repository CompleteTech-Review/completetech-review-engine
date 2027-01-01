import {
  normalizeProviderError,
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderCapabilities,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderStreamEvent,
  type ProviderStreamRequest,
} from '@ctr/core';
import {
  encodeOpenAICompatibleRequest,
  type OpenAICompatibleProfile,
} from './openai-compatible-codec.js';
import type { RunCacheObservationHandoff } from './cache-observation-handoff.js';
import { Operation } from './transport.js';

const PROVIDER = 'openai-compatible';
const MAX_RESPONSE_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 5000;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

/** Synthetic byte exchange for offline invocation. No URLs, credentials or live transports. */
export type CompatibleByteExchange = (body: string, signal: AbortSignal) => Promise<Uint8Array>;

export interface CompatibleInvokeAdapterOptions {
  /** Profile produced by `defineOpenAICompatibleProfile`. */
  readonly profile: OpenAICompatibleProfile;
  /** Injected offline byte exchange; receives the encoded JSON request body. */
  readonly exchange: CompatibleByteExchange;
  /** Whole-operation deadline in milliseconds; default 5000 (100–30000). */
  readonly timeoutMs?: number;
}

/** Internal per-call observation opt-in; ordinary provider call options stay unchanged. */
export interface CompatibleCallOptions extends ProviderCallOptions {
  readonly runCacheObservation?: RunCacheObservationHandoff;
}

function assertPlainOptions(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw failure('invalid_request');
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw failure('invalid_request');
  }
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) {
      throw failure('invalid_request');
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) {
      throw failure('invalid_request');
    }
    result[key] = descriptor.value as unknown;
  }
  return result;
}

function failure(kind: 'invalid_request' | 'output_invalid'): ProviderError {
  return new ProviderError({ provider: PROVIDER, kind });
}

function normalizeFailure(error: unknown): ProviderError {
  const safe = normalizeProviderError(PROVIDER, error);
  return new ProviderError({
    provider: PROVIDER,
    kind: safe.kind,
    ...(safe.statusCode === undefined ? {} : { statusCode: safe.statusCode }),
  });
}

function verifyProfile(value: unknown): OpenAICompatibleProfile {
  if (
    value === null ||
    typeof value !== 'object' ||
    !Object.isFrozen(value) ||
    !('profile' in value) ||
    value.profile !== 'openai-compatible-text/v1' ||
    !('model' in value) ||
    typeof value.model !== 'string' ||
    !('capabilities' in value) ||
    value.capabilities === null ||
    typeof value.capabilities !== 'object' ||
    !Object.isFrozen(value.capabilities) ||
    !('streaming' in value.capabilities) ||
    value.capabilities.streaming !== false ||
    !('toolCalls' in value.capabilities) ||
    value.capabilities.toolCalls !== false ||
    !('structuredOutput' in value.capabilities) ||
    typeof value.capabilities.structuredOutput !== 'boolean'
  ) {
    throw failure('invalid_request');
  }
  const profile = value as OpenAICompatibleProfile;
  // Probe membership in the codec's private WeakSet without performing I/O.
  encodeOpenAICompatibleRequest(profile, {
    model: profile.model,
    messages: [{ role: 'user', content: 'probe' }],
    maxOutputTokens: 1,
  });
  return profile;
}

/**
 * Internal offline `ProviderAdapter` wrapping the OpenAI-compatible codec over an
 * injected synthetic byte exchange. Excludes URLs, credentials, live transports,
 * registry activation and endpoint conformance claims under ADR 0012.
 */
export class CompatibleInvokeAdapter implements ProviderAdapter {
  readonly provider = PROVIDER;
  readonly capabilities: ProviderCapabilities;
  private readonly profile: OpenAICompatibleProfile;
  private readonly exchange: CompatibleByteExchange;
  private readonly timeoutMs: number;

  constructor(options: CompatibleInvokeAdapterOptions) {
    const raw = assertPlainOptions(options, ['profile', 'exchange', 'timeoutMs']);
    const profile = verifyProfile(raw['profile']);
    const exchange = raw['exchange'];
    const timeoutMs = raw['timeoutMs'] === undefined ? DEFAULT_TIMEOUT_MS : raw['timeoutMs'];
    if (
      typeof exchange !== 'function' ||
      typeof timeoutMs !== 'number' ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 100 ||
      timeoutMs > 30_000
    ) {
      throw failure('invalid_request');
    }
    this.profile = profile;
    this.exchange = exchange as CompatibleByteExchange;
    this.timeoutMs = timeoutMs;
    this.capabilities = Object.freeze({
      streaming: false,
      structuredOutput: profile.capabilities.structuredOutput,
    });
  }

  async invoke<T = never>(
    request: ProviderRequest<T>,
    options?: CompatibleCallOptions,
  ): Promise<ProviderResponse<T>> {
    const operation = new Operation(
      options?.signal,
      this.timeoutMs,
      this.provider,
      options?.trackCompletion,
    );
    try {
      operation.active();
      const encoded = encodeOpenAICompatibleRequest(this.profile, request);
      const bytes = await operation.wait(() => this.exchange(encoded.body, operation.signal));
      operation.active();
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_RESPONSE_BYTES) {
        throw failure('output_invalid');
      }
      let rawJson: string;
      try {
        rawJson = utf8Decoder.decode(bytes);
      } catch {
        throw failure('output_invalid');
      }
      const decoded = await operation.wait(() => encoded.decodeWithCacheUsage(rawJson));
      operation.active();
      options?.runCacheObservation?.capture({
        usage: decoded.response.usage,
        ...(decoded.cacheReadInputTokens === undefined
          ? {}
          : { cacheUsage: { cacheReadInputTokens: decoded.cacheReadInputTokens } }),
      });
      return decoded.response;
    } catch (error) {
      operation.active();
      throw normalizeFailure(error);
    } finally {
      operation.close();
    }
  }

  stream(
    _request: ProviderStreamRequest,
    _options?: ProviderCallOptions,
  ): AsyncIterable<ProviderStreamEvent> {
    return {
      [Symbol.asyncIterator](): AsyncIterator<ProviderStreamEvent> {
        return {
          next: () => Promise.reject(failure('invalid_request')),
        };
      },
    };
  }
}
