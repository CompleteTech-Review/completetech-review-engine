import {
  checkProviderRequest,
  normalizeProviderError,
  parseStructuredOutput,
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderStreamEvent,
  type ProviderStreamRequest,
} from '@ctr/core';
import { z } from 'zod';
import {
  events,
  MAX_REQUEST_BYTES,
  Operation,
  readBody,
  trackOperationCleanup,
} from './transport.js';
import { fail, record, response, streamState } from './openai-protocol.js';

function fields(value: object, allowed: readonly string[]): void {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (
    (prototype !== null && prototype !== Object.prototype) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string' || !allowed.includes(key))
  )
    fail('invalid_request');
}
function normalized(error: unknown): ProviderError {
  const safe = normalizeProviderError('openai', error);
  // Shared bounded framing currently emits Anthropic-tagged errors. Never expose them.
  return new ProviderError({
    provider: 'openai',
    kind: safe.kind,
    ...(safe.statusCode === undefined ? {} : { statusCode: safe.statusCode }),
  });
}
function json(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    return fail();
  }
}

export interface OpenAIProviderOptions {
  /** Commercial API secret resolved by trusted composition; never read from ambient env. */
  readonly apiKey: string;
  /** Explicit canonical serving model, qualified externally for this text-only profile. */
  readonly model: string;
  /** Re-read current authoritative connection-bound terms before every operation. */
  readonly authorize: (signal: AbortSignal) => Promise<void>;
  /** Entire operation including admission and consumer pauses; default 5000ms. */
  readonly timeoutMs?: number;
}

/** Disabled-by-default source. Construction does not activate registry routing or call a provider. */
export class OpenAIProviderAdapter implements ProviderAdapter {
  readonly provider = 'openai';
  readonly capabilities = Object.freeze({ streaming: true, structuredOutput: true });
  readonly #apiKey: string;
  private readonly model: string;
  private readonly authorize: OpenAIProviderOptions['authorize'];
  private readonly timeoutMs: number;
  constructor(options: OpenAIProviderOptions) {
    if (!options || typeof options !== 'object') fail('invalid_request');
    fields(options, ['apiKey', 'model', 'authorize', 'timeoutMs']);
    const { apiKey, model, authorize, timeoutMs = 5000 } = options;
    if (
      typeof apiKey !== 'string' ||
      !/^[\x21-\x7e]{8,4096}$/u.test(apiKey) ||
      typeof model !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,255}$/u.test(model) ||
      typeof authorize !== 'function' ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 100 ||
      timeoutMs > 30_000
    )
      fail('invalid_request');
    this.#apiKey = apiKey;
    this.model = model;
    this.authorize = authorize;
    this.timeoutMs = timeoutMs;
  }

  async invoke<T = never>(
    request: ProviderRequest<T>,
    options?: ProviderCallOptions,
  ): Promise<ProviderResponse<T>> {
    const operation = new Operation(options?.signal, this.timeoutMs, this.provider);
    try {
      operation.active();
      const { body, checked, limit } = this.prepare(request, false);
      const http = await this.post(operation, body, false);
      const result = response(json(await readBody(operation, http)), this.model, limit);
      const output =
        checked === undefined
          ? undefined
          : await operation.wait(() =>
              parseStructuredOutput(this.provider, checked.schema, result.text),
            );
      operation.active();
      return { provider: this.provider, model: this.model, ...result, output };
    } catch (error) {
      operation.active();
      throw normalized(error);
    } finally {
      operation.close();
    }
  }

  async *stream(
    request: ProviderStreamRequest,
    options?: ProviderCallOptions,
  ): AsyncGenerator<ProviderStreamEvent> {
    const operation = new Operation(options?.signal, this.timeoutMs, this.provider);
    try {
      operation.active();
      const { body, limit } = this.prepare(request, true);
      const http = await this.post(operation, body, true);
      const state = streamState(this.model, limit);
      for await (const event of events(operation, http)) {
        operation.active();
        const text = state.accept(event.event, event.data);
        if (text) yield { type: 'text_delta', text };
      }
      const result = state.finish();
      operation.active();
      operation.close();
      yield { type: 'completed', finishReason: result.finishReason, usage: result.usage };
    } catch (error) {
      operation.active();
      throw normalized(error);
    } finally {
      operation.close();
    }
  }

  private async post(operation: Operation, body: string, stream: boolean): Promise<Response> {
    try {
      const admitted = await operation.wait(() => this.authorize(operation.signal));
      if (admitted !== undefined) fail('authentication');
    } catch {
      operation.active();
      fail('authentication');
    }
    const http = await operation.wait(() =>
      fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        redirect: 'error',
        signal: operation.signal,
        body,
        headers: {
          authorization: `Bearer ${this.#apiKey}`,
          'content-type': 'application/json',
          accept: stream ? 'text/event-stream' : 'application/json',
        },
      }),
    );
    if (http.status !== 200) {
      let code: unknown;
      try {
        code = record(record(json(await readBody(operation, http, 8192)))['error'])['code'];
      } catch {
        operation.active();
      }
      throw normalized({ status: http.status, code });
    }
    const expected = stream ? 'text/event-stream' : 'application/json';
    if (http.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== expected) {
      const closing = http.body?.cancel();
      if (closing) {
        trackOperationCleanup(operation.signal, closing);
        void closing.catch(() => {});
      }
      fail();
    }
    return http;
  }

  private prepare<T>(request: ProviderRequest<T>, stream: boolean) {
    if (!request || typeof request !== 'object') fail('invalid_request');
    fields(request, ['model', 'messages', 'maxOutputTokens', 'structuredOutput']);
    const { model, messages, maxOutputTokens = 1024, structuredOutput } = request;
    if (!Array.isArray(messages)) fail('invalid_request');
    const size = messages.length;
    if (!Number.isSafeInteger(size) || size < 1 || size > 128) fail('invalid_request');
    const owned: Array<ProviderRequest['messages'][number]> = [];
    for (let index = 0; index < size; index += 1) {
      const message = messages[index];
      if (!message || typeof message !== 'object') fail('invalid_request');
      fields(message, ['role', 'content']);
      const { role, content } = message;
      owned.push({ role, content });
    }
    if (structuredOutput !== undefined) {
      if (!structuredOutput || typeof structuredOutput !== 'object') fail('invalid_request');
      fields(structuredOutput, ['name', 'schema']);
    }
    const checked = checkProviderRequest(
      this.provider,
      this.capabilities,
      {
        model,
        messages: owned,
        maxOutputTokens,
        ...(structuredOutput === undefined ? {} : { structuredOutput }),
      },
      stream ? 'stream' : 'invoke',
    );
    if (
      model !== this.model ||
      !Number.isSafeInteger(maxOutputTokens) ||
      maxOutputTokens < 16 ||
      maxOutputTokens > 8192
    )
      fail('invalid_request');
    let format: unknown = { type: 'text' };
    if (checked) {
      if (!/^[a-zA-Z0-9_-]{1,64}$/u.test(checked.name)) fail('invalid_request');
      let schema: Record<string, unknown>;
      try {
        schema = z.toJSONSchema(checked.schema, {
          target: 'draft-7',
          io: 'output',
          cycles: 'throw',
          unrepresentable: 'throw',
        });
      } catch {
        fail('invalid_request');
      }
      // Strict OpenAI schemas require an object root and all properties required.
      const visit = (node: Record<string, unknown>, depth: number): void => {
        if (depth > 10 || (Array.isArray(node['enum']) && node['enum'].length > 250))
          fail('invalid_request');
        if (node['properties']) {
          const props = node['properties'] as Record<string, Record<string, unknown>>;
          const required = node['required'];
          if (
            Object.keys(props).length &&
            (!Array.isArray(required) || Object.keys(props).some((key) => !required.includes(key)))
          )
            fail('invalid_request');
          for (const child of Object.values(props)) visit(child, depth + 1);
        }
        if (node['items']) visit(node['items'] as Record<string, unknown>, depth + 1);
        if (Array.isArray(node['anyOf']))
          for (const child of node['anyOf']) visit(record(child), depth + 1);
      };
      if (schema['type'] !== 'object' || Buffer.byteLength(JSON.stringify(schema)) > 32_768)
        fail('invalid_request');
      visit(schema, 1);
      format = { type: 'json_schema', name: checked.name, schema, strict: true };
    }
    const body = JSON.stringify({
      model,
      input: owned,
      max_output_tokens: maxOutputTokens,
      stream,
      store: false,
      text: { format },
    });
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) fail('invalid_request');
    return { body, checked, limit: maxOutputTokens };
  }
}
