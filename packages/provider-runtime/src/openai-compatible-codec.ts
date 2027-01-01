import {
  checkProviderRequest,
  parseStructuredOutput,
  ProviderError,
  type ProviderRequest,
  type ProviderResponse,
} from '@ctr/core';
import { z } from 'zod';

const PROVIDER = 'openai-compatible';
const MAX_REQUEST_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_SCHEMA_BYTES = 64 * 1024;
const families = ['vllm', 'sglang', 'ollama', 'llama.cpp', 'openrouter'] as const;

/** Explicit source declarations, never measured capabilities or activation authority. */
export interface OpenAICompatibleProfileInput {
  readonly family: (typeof families)[number];
  readonly model: string;
  /** Exact expected response identity; an alias must be declared explicitly. */
  readonly responseModel: string;
  readonly outputTokenField: 'max_tokens' | 'max_completion_tokens';
  readonly structuredOutput: 'none' | 'json_object' | 'json_schema';
}

export interface OpenAICompatibleProfile extends OpenAICompatibleProfileInput {
  readonly profile: 'openai-compatible-text/v1';
  readonly capabilities: Readonly<{
    streaming: false;
    toolCalls: false;
    structuredOutput: boolean;
  }>;
}

export interface OpenAICompatibleEncodedRequest<T> {
  readonly body: string;
  /** Binds decoding to the owned model, token budget and compiled request schema. */
  decode(rawJson: string): Promise<ProviderResponse<T>>;
  /** Internal usage projection for adapters; never changes the public response. */
  decodeWithCacheUsage(rawJson: string): Promise<{
    readonly response: ProviderResponse<T>;
    readonly cacheReadInputTokens?: number;
  }>;
}

const profiles = new WeakSet<OpenAICompatibleProfile>();

function failure(kind: 'invalid_request' | 'output_invalid' | 'content_filtered'): ProviderError {
  return new ProviderError({ provider: PROVIDER, kind });
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw 0;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw 0;
  return value as Record<string, unknown>;
}

/** Copy data properties only; do not validate one getter result then serialize another. */
function snapshot(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  const source = record(value);
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(source)) {
    if (typeof key !== 'string' || !allowed.includes(key)) throw 0;
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (!descriptor || !('value' in descriptor)) throw 0;
    result[key] = descriptor.value as unknown;
  }
  return result;
}

function text(value: unknown, limit: number): string {
  if (
    typeof value !== 'string' ||
    !value.length ||
    value.length > limit ||
    /[\ud800-\udfff]/u.test(value)
  )
    throw 0;
  return value;
}

function identity(value: unknown): string {
  const result = text(value, 256);
  if (result !== result.trim()) throw 0;
  for (const character of result) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) throw 0;
  }
  return result;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw 0;
  return value;
}

/** Inspect owned validated JSON, including escapes exposed by its second JSON parse. */
function checkStructuredUnicode(output: unknown): void {
  // The bounded response can contain fewer value nodes than raw UTF-8 bytes.
  // The core declaration compiler already limits nesting to 32 levels.
  let remaining = MAX_RESPONSE_BYTES;
  const visit = (value: unknown, depth: number): void => {
    if (--remaining < 0 || depth > 32) throw 0;
    if (typeof value === 'string') {
      if (/[\ud800-\udfff]/u.test(value)) throw 0;
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
    } else if (value !== null && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        if (/[\ud800-\udfff]/u.test(key)) throw 0;
        visit(item, depth + 1);
      }
    }
  };
  visit(output, 0);
}

/** No family supplies implicit quirks, model aliases, token limits or schema support. */
export function defineOpenAICompatibleProfile(
  input: OpenAICompatibleProfileInput,
): OpenAICompatibleProfile {
  try {
    const value = snapshot(input, [
      'family',
      'model',
      'responseModel',
      'outputTokenField',
      'structuredOutput',
    ]);
    if (
      !families.includes(value['family'] as OpenAICompatibleProfileInput['family']) ||
      !['max_tokens', 'max_completion_tokens'].includes(value['outputTokenField'] as string) ||
      !['none', 'json_object', 'json_schema'].includes(value['structuredOutput'] as string)
    )
      throw 0;
    const profile: OpenAICompatibleProfile = Object.freeze({
      family: value['family'] as OpenAICompatibleProfileInput['family'],
      model: identity(value['model']),
      responseModel: identity(value['responseModel']),
      outputTokenField: value[
        'outputTokenField'
      ] as OpenAICompatibleProfileInput['outputTokenField'],
      structuredOutput: value[
        'structuredOutput'
      ] as OpenAICompatibleProfileInput['structuredOutput'],
      profile: 'openai-compatible-text/v1',
      capabilities: Object.freeze({
        streaming: false,
        toolCalls: false,
        structuredOutput: value['structuredOutput'] !== 'none',
      }),
    });
    profiles.add(profile);
    return profile;
  } catch {
    throw failure('invalid_request');
  }
}

/** Pure encoder and bound decoder. No endpoint, credential, executor or transport input. */
export function encodeOpenAICompatibleRequest<T = never>(
  profile: OpenAICompatibleProfile,
  request: ProviderRequest<T>,
): OpenAICompatibleEncodedRequest<T> {
  try {
    if (!profiles.has(profile)) throw 0;
    const raw = snapshot(request, ['model', 'messages', 'maxOutputTokens', 'structuredOutput']);
    const model = identity(raw['model']);
    const budget = count(raw['maxOutputTokens']);
    if (model !== profile.model || budget < 1 || budget > 8192) throw 0;
    const source = raw['messages'];
    if (!Array.isArray(source) || Object.getPrototypeOf(source) !== Array.prototype) throw 0;
    const length = Object.getOwnPropertyDescriptor(source, 'length')?.value as unknown;
    if (typeof length !== 'number' || length < 1 || length > 128) throw 0;
    if (Reflect.ownKeys(source).length !== length + 1) throw 0;
    let contentBytes = 0;
    const messages = [];
    for (let index = 0; index < length; index += 1) {
      const item = Object.getOwnPropertyDescriptor(source, String(index));
      if (!item || !('value' in item)) throw 0;
      const message = snapshot(item.value, ['role', 'content']);
      const content = text(message['content'], MAX_REQUEST_BYTES);
      contentBytes += Buffer.byteLength(content);
      if (contentBytes > MAX_REQUEST_BYTES) throw 0;
      messages.push({ role: message['role'], content });
    }
    const structured =
      raw['structuredOutput'] === undefined
        ? undefined
        : snapshot(raw['structuredOutput'], ['name', 'schema']);
    if (structured) identity(structured['name']);
    const owned = { model, messages, maxOutputTokens: budget, structuredOutput: structured };
    const checked = checkProviderRequest(
      PROVIDER,
      profile.capabilities,
      owned as unknown as ProviderRequest<T>,
      'invoke',
    );
    // Bound the normalized retained declaration in both modes, independently
    // of whether the wire request includes it. Initial compilation precedes this cap.
    const jsonSchema =
      checked === undefined
        ? undefined
        : z.toJSONSchema(checked.schema, {
            target: 'draft-7',
            io: 'output',
            cycles: 'throw',
            unrepresentable: 'throw',
          });
    if (
      jsonSchema !== undefined &&
      Buffer.byteLength(JSON.stringify(jsonSchema)) > MAX_SCHEMA_BYTES
    )
      throw 0;
    const responseFormat =
      checked === undefined
        ? undefined
        : profile.structuredOutput === 'json_object'
          ? { type: 'json_object' }
          : {
              type: 'json_schema',
              json_schema: {
                name: checked.name,
                strict: false,
                schema: jsonSchema,
              },
            };
    const body = JSON.stringify({
      model,
      messages,
      stream: false,
      n: 1,
      [profile.outputTokenField]: budget,
      ...(responseFormat === undefined ? {} : { response_format: responseFormat }),
    });
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) throw 0;
    const decodeWithCacheUsage = async (
      rawJson: string,
    ): Promise<{
      readonly response: ProviderResponse<T>;
      readonly cacheReadInputTokens?: number;
    }> => {
      // Only this decoder's own refusal classification is retained. Raw errors never escape.
      const decoded = decodeResponse(rawJson, profile.responseModel, budget);
      const result = decoded.result;
      let output: T | undefined;
      try {
        output =
          checked === undefined
            ? undefined
            : await parseStructuredOutput(PROVIDER, checked.schema, result.text);
        checkStructuredUnicode(output);
      } catch {
        throw failure('output_invalid');
      }
      return {
        response: { provider: PROVIDER, model, ...result, output },
        ...(decoded.cacheReadInputTokens === undefined
          ? {}
          : { cacheReadInputTokens: decoded.cacheReadInputTokens }),
      };
    };
    return Object.freeze({
      body,
      async decode(rawJson: string): Promise<ProviderResponse<T>> {
        return (await decodeWithCacheUsage(rawJson)).response;
      },
      decodeWithCacheUsage,
    });
  } catch {
    throw failure('invalid_request');
  }
}

function decodeResponse(
  rawJson: string,
  model: string,
  budget: number,
): {
  readonly result: Pick<ProviderResponse, 'text' | 'finishReason' | 'usage'>;
  readonly cacheReadInputTokens?: number;
} {
  let filtered = false;
  try {
    const json = text(rawJson, MAX_RESPONSE_BYTES);
    if (Buffer.byteLength(json) > MAX_RESPONSE_BYTES) throw 0;
    const raw = snapshot(JSON.parse(json) as unknown, [
      'id',
      'object',
      'created',
      'model',
      'choices',
      'usage',
      'system_fingerprint',
      'service_tier',
    ]);
    identity(raw['id']);
    count(raw['created']);
    if (raw['object'] !== 'chat.completion' || identity(raw['model']) !== model) throw 0;
    for (const key of ['system_fingerprint', 'service_tier']) {
      if (raw[key] !== undefined && raw[key] !== null) identity(raw[key]);
    }
    const choices = raw['choices'];
    if (!Array.isArray(choices) || choices.length !== 1) throw 0;
    const choice = snapshot(choices[0], ['index', 'message', 'finish_reason', 'logprobs']);
    if (choice['index'] !== 0 || (choice['logprobs'] !== undefined && choice['logprobs'] !== null))
      throw 0;
    const message = snapshot(choice['message'], [
      'role',
      'content',
      'refusal',
      'tool_calls',
      'function_call',
      'audio',
      'reasoning',
      'reasoning_content',
      'reasoning_details',
    ]);
    if (message['role'] !== 'assistant') throw 0;
    for (const key of [
      'tool_calls',
      'function_call',
      'audio',
      'reasoning',
      'reasoning_content',
      'reasoning_details',
    ]) {
      if (message[key] !== undefined && message[key] !== null) throw 0;
    }
    const refusal = message['refusal'];
    if (refusal !== undefined && refusal !== null) {
      text(refusal, MAX_RESPONSE_BYTES);
      filtered = true;
      throw 0;
    }
    if (choice['finish_reason'] === 'content_filter') {
      filtered = true;
      throw 0;
    }
    const finishReason = choice['finish_reason'];
    if (finishReason !== 'stop' && finishReason !== 'length') throw 0;
    const content = text(message['content'], MAX_RESPONSE_BYTES);
    const usage = snapshot(raw['usage'], [
      'prompt_tokens',
      'completion_tokens',
      'total_tokens',
      'prompt_tokens_details',
      'completion_tokens_details',
    ]);
    const inputTokens = count(usage['prompt_tokens']);
    const outputTokens = count(usage['completion_tokens']);
    const total = count(usage['total_tokens']);
    if (
      !Number.isSafeInteger(inputTokens + outputTokens) ||
      total !== inputTokens + outputTokens ||
      outputTokens > budget
    )
      throw 0;
    let cacheReadInputTokens: number | undefined;
    for (const [key, allowed] of [
      ['prompt_tokens_details', ['cached_tokens', 'audio_tokens']],
      [
        'completion_tokens_details',
        [
          'reasoning_tokens',
          'audio_tokens',
          'accepted_prediction_tokens',
          'rejected_prediction_tokens',
        ],
      ],
    ] as const) {
      if (usage[key] === undefined || usage[key] === null) continue;
      const details = snapshot(usage[key], allowed);
      for (const name of Object.keys(details)) {
        const value = count(details[name]);
        if (name === 'cached_tokens' ? value > inputTokens : value !== 0) throw 0;
        if (name === 'cached_tokens') cacheReadInputTokens = value;
      }
    }
    return {
      result: { text: content, finishReason, usage: { inputTokens, outputTokens } },
      ...(cacheReadInputTokens === undefined ? {} : { cacheReadInputTokens }),
    };
  } catch {
    throw failure(filtered ? 'content_filtered' : 'output_invalid');
  }
}
