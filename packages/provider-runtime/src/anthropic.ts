import {
  checkProviderRequest,
  normalizeProviderError,
  parseStructuredOutput,
  ProviderUsageSchema,
  ProviderError,
  ProviderErrorKindSchema,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderStreamEvent,
  type ProviderStreamRequest,
} from '@ctr/core';
import { z } from 'zod';
import { anthropicProtocol } from './anthropic-protocol.js';
import type { RunCacheObservationHandoff } from './cache-observation-handoff.js';
import { getAnthropicTextModelProfile } from './model-profile.js';
import type { WireRequest, WireResult } from './protocol.js';
import { events, failure, MAX_REQUEST_BYTES, Operation, post, readBody } from './transport.js';

function unsupportedFields(value: object, allowed: readonly string[]): boolean {
  // Request DTOs are plain records. Reject custom prototypes so inherited tool
  // context cannot disappear when we snapshot the supported own fields.
  const prototype: unknown = Object.getPrototypeOf(value);
  return (
    (prototype !== null && prototype !== Object.prototype) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string' || !allowed.includes(key))
  );
}

export interface AnthropicProviderOptions {
  /** Commercial API secret from a trusted resolver, never a subscription runtime. */
  readonly apiKey: string;
  /** Re-read authoritative, current connection-bound terms admission before each request. */
  readonly authorize: (signal: AbortSignal) => Promise<void>;
  /** Entire operation including admission, response and consumer stream time. Default 5000ms. */
  readonly timeoutMs?: number;
  /** Explicit ephemeral cache breakpoint on the last leading system block. Default false. */
  readonly cacheSystemPrefix?: boolean;
}

export interface VertexAnthropicProviderOptions {
  /** Google Cloud project ID and a single regional Vertex endpoint. */
  readonly project: string;
  readonly region: string;
  /** Short-lived access token from a trusted resolver. */
  readonly accessToken: string;
  readonly authorize: (signal: AbortSignal) => Promise<void>;
  readonly timeoutMs?: number;
  readonly cacheSystemPrefix?: boolean;
}

type VertexRoute = { readonly project: string; readonly region: string };

/** Internal offline observation opt-in; ordinary provider call options stay unchanged. */
export interface AnthropicCallOptions extends ProviderCallOptions {
  readonly runCacheObservation?: RunCacheObservationHandoff;
}

class AnthropicAdapter<P extends 'anthropic' | 'vertex-anthropic'> implements ProviderAdapter {
  readonly provider: P;
  readonly capabilities = Object.freeze({ streaming: true, structuredOutput: true });
  readonly #apiKey: string;
  readonly #authorize: AnthropicProviderOptions['authorize'];
  readonly #timeoutMs: number;
  readonly #cacheSystemPrefix: boolean;
  readonly #vertex: VertexRoute | undefined;

  constructor(options: AnthropicProviderOptions, provider: P, vertex?: VertexRoute) {
    this.#vertex = vertex;
    this.provider = provider;
    Object.defineProperty(this, 'provider', { writable: false, configurable: false });
    if (
      !options ||
      typeof options.apiKey !== 'string' ||
      !/^[\x21-\x7e]{8,4096}$/u.test(options.apiKey) ||
      options.apiKey.startsWith('sk-ant-oat') ||
      typeof options.authorize !== 'function' ||
      (options.cacheSystemPrefix !== undefined && typeof options.cacheSystemPrefix !== 'boolean')
    )
      throw failure('invalid_request', this.provider);
    this.#timeoutMs = options.timeoutMs ?? 5000;
    if (!Number.isInteger(this.#timeoutMs) || this.#timeoutMs < 100 || this.#timeoutMs > 30_000)
      throw failure('invalid_request', this.provider);
    this.#apiKey = options.apiKey;
    this.#authorize = options.authorize;
    this.#cacheSystemPrefix = options.cacheSystemPrefix ?? false;
  }

  async invoke<T = never>(
    request: ProviderRequest<T>,
    options?: AnthropicCallOptions,
  ): Promise<ProviderResponse<T>> {
    const operation = new Operation(
      options?.signal,
      this.#timeoutMs,
      this.provider,
      options?.trackCompletion,
    );
    try {
      operation.active();
      const { wire, checked } = this.#prepare(request, false);
      const body = this.#body(wire, false);
      await this.#admit(operation);
      const response = await post(
        operation,
        this.#headers(),
        body,
        false,
        this.#destination(wire.model, false),
      );
      const bytes = await readBody(operation, response);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)) as unknown;
      } catch {
        throw failure('output_invalid');
      }
      const result = anthropicProtocol.response(raw, wire.model);
      this.#validResult(result, wire.maxOutputTokens);
      const output =
        checked === undefined
          ? undefined
          : await operation.wait(() =>
              parseStructuredOutput(this.provider, checked.schema, result.text),
            );
      operation.active();
      options?.runCacheObservation?.capture(result);
      return {
        provider: this.provider,
        model: wire.model,
        text: result.text,
        finishReason: result.finishReason,
        usage: result.usage,
        output,
      };
    } catch (error) {
      operation.active();
      throw this.#normalizeError(error);
    } finally {
      operation.close();
    }
  }

  async *stream(
    request: ProviderStreamRequest,
    options?: AnthropicCallOptions,
  ): AsyncGenerator<ProviderStreamEvent> {
    const operation = new Operation(
      options?.signal,
      this.#timeoutMs,
      this.provider,
      options?.trackCompletion,
    );
    try {
      operation.active();
      const { wire } = this.#prepare(request, true);
      const body = this.#body(wire, true);
      await this.#admit(operation);
      const response = await post(
        operation,
        this.#headers(),
        body,
        true,
        this.#destination(wire.model, true),
      );
      const state = anthropicProtocol.stream(wire.model);
      let result: WireResult | undefined;
      for await (const event of events(operation, response)) {
        operation.active();
        const next = state.accept(event.event, event.data);
        if (next.completed) {
          if (result) throw failure('output_invalid');
          this.#validResult(next.completed, wire.maxOutputTokens);
          result = next.completed;
        }
        if (next.text) yield { type: 'text_delta', text: next.text };
      }
      state.finish();
      if (!result) throw failure('output_invalid');
      operation.active();
      options?.runCacheObservation?.capture(result);
      // No socket, policy promise or deadline survives a completion event.
      operation.close();
      yield { type: 'completed', finishReason: result.finishReason, usage: result.usage };
    } catch (error) {
      operation.active();
      throw this.#normalizeError(error);
    } finally {
      operation.close();
    }
  }

  #normalizeError(error: unknown): ProviderError {
    // Core may pass through a caller-owned ProviderError, including accessors.
    try {
      const { provider, kind, statusCode } = normalizeProviderError(this.provider, error);
      if (
        typeof provider === 'string' &&
        ProviderErrorKindSchema.safeParse(kind).success &&
        (statusCode === undefined ||
          (Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599))
      ) {
        return new ProviderError({
          provider: this.provider,
          kind,
          ...(statusCode === undefined ? {} : { statusCode }),
        });
      }
    } catch {
      // Never propagate exceptions from inspecting the original error.
    }
    return new ProviderError({ provider: this.provider, kind: 'unknown' });
  }

  async #admit(operation: Operation): Promise<void> {
    try {
      const admitted = await operation.wait(() => this.#authorize(operation.signal));
      if (admitted !== undefined) throw failure('invalid_request');
    } catch {
      operation.active();
      // Never copy a policy store exception or receive/send a key after denial.
      throw normalizeProviderError(this.provider, { status: 403 });
    }
  }

  #prepare<T>(request: ProviderRequest<T>, stream: boolean) {
    if (
      !request ||
      typeof request !== 'object' ||
      unsupportedFields(request, ['model', 'messages', 'maxOutputTokens', 'structuredOutput'])
    )
      throw failure('invalid_request');
    // Own each caller-supplied property once. Validate and transmit these same
    // values, including array entries, so accessors cannot swap in unchecked data.
    const model = request.model;
    const messages = request.messages;
    const structured = request.structuredOutput;
    const outputTokenLimit = request.maxOutputTokens;
    if (!Array.isArray(messages)) throw failure('invalid_request');
    const messageCount = messages.length;
    if (!Number.isSafeInteger(messageCount) || messageCount < 1 || messageCount > 128)
      throw failure('invalid_request');
    const ownedMessages: Array<WireRequest['messages'][number]> = [];
    // Indexed reads keep the cap authoritative even for custom array iterators.
    for (let index = 0; index < messageCount; index += 1) {
      const message = messages[index];
      if (
        !message ||
        typeof message !== 'object' ||
        unsupportedFields(message, ['role', 'content'])
      )
        throw failure('invalid_request');
      const role = message.role;
      const content = message.content;
      ownedMessages.push(Object.freeze({ role, content }));
    }
    const owned = {
      model,
      messages: Object.freeze(ownedMessages),
      maxOutputTokens: outputTokenLimit === undefined ? 1024 : outputTokenLimit,
      ...(structured === undefined ? {} : { structuredOutput: structured }),
    };
    const checked = checkProviderRequest(
      this.provider,
      this.capabilities,
      owned,
      stream ? 'stream' : 'invoke',
    );
    if (
      !getAnthropicTextModelProfile(owned.model) ||
      !Number.isSafeInteger(owned.maxOutputTokens) ||
      owned.maxOutputTokens > 8192 ||
      Buffer.byteLength(JSON.stringify(owned.messages)) > MAX_REQUEST_BYTES
    )
      throw failure('invalid_request');
    let jsonSchema: Record<string, unknown> | undefined;
    if (checked) {
      try {
        jsonSchema = z.toJSONSchema(checked.schema, {
          target: 'draft-7',
          io: 'output',
          cycles: 'throw',
          unrepresentable: 'throw',
        });
      } catch {
        throw failure('invalid_request');
      }
    }
    const wire: WireRequest = Object.freeze({
      model: owned.model,
      messages: owned.messages,
      maxOutputTokens: owned.maxOutputTokens,
      cacheSystemPrefix: this.#cacheSystemPrefix,
      ...(jsonSchema === undefined ? {} : { jsonSchema }),
    });
    return { wire, checked };
  }

  #headers(): Record<string, string> {
    return this.#vertex
      ? { authorization: `Bearer ${this.#apiKey}` }
      : anthropicProtocol.headers(this.#apiKey);
  }

  #destination(model: string, stream: boolean): string | undefined {
    if (!this.#vertex) return undefined;
    const { project, region } = this.#vertex;
    return `https://${region}-aiplatform.googleapis.com/v1/projects/${project}/locations/${region}/publishers/anthropic/models/${model}:${stream ? 'streamRawPredict' : 'rawPredict'}`;
  }

  #body(request: WireRequest, stream: boolean): string {
    const payload = anthropicProtocol.body(request, stream);
    if (this.#vertex) {
      delete payload['model'];
      payload['anthropic_version'] = 'vertex-2023-10-16';
    }
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) throw failure('invalid_request');
    return body;
  }

  #validResult(result: WireResult, maxOutputTokens: number): void {
    if (
      typeof result.text !== 'string' ||
      !ProviderUsageSchema.safeParse(result.usage).success ||
      !Number.isSafeInteger(result.usage.inputTokens) ||
      !Number.isSafeInteger(result.usage.outputTokens) ||
      result.usage.outputTokens > maxOutputTokens
    )
      throw failure('output_invalid');
  }
}

/** Fixed first-party origin, with no endpoint or consumer OAuth fallback. */
export class AnthropicProviderAdapter extends AnthropicAdapter<'anthropic'> {
  constructor(options: AnthropicProviderOptions) {
    super(options, 'anthropic');
  }
}

/** Regional Vertex source profile; production registry activation is separate. */
export class VertexAnthropicProviderAdapter extends AnthropicAdapter<'vertex-anthropic'> {
  constructor(options: VertexAnthropicProviderOptions) {
    if (!options) throw failure('invalid_request', 'vertex-anthropic');
    const { project, region, accessToken, authorize, timeoutMs, cacheSystemPrefix } = options;
    if (
      typeof project !== 'string' ||
      !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u.test(project) ||
      typeof region !== 'string' ||
      // Reserve 11 characters for -aiplatform in the 63-character DNS label.
      region.length > 52 ||
      !/^[a-z]+(?:-[a-z0-9]+)+[0-9]$/u.test(region)
    )
      throw failure('invalid_request', 'vertex-anthropic');
    super(
      {
        apiKey: accessToken,
        authorize,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(cacheSystemPrefix === undefined ? {} : { cacheSystemPrefix }),
      },
      'vertex-anthropic',
      Object.freeze({ project, region }),
    );
  }
}
