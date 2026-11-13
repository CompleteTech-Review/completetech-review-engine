import { ProviderError, normalizeProviderError, type ProviderFinishReason } from '@ctr/core';
import type { VendorProtocol, WireRequest, WireResult, WireStream } from './protocol.js';

function invalid(): never {
  throw new ProviderError({ provider: 'anthropic', kind: 'output_invalid' });
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}

function string(value: unknown): string {
  if (typeof value !== 'string') invalid();
  return value;
}

function identity(value: unknown): string {
  const result = string(value);
  if (!result.length || result.length > 256) invalid();
  return result;
}

function usage(value: unknown): WireResult['usage'] {
  const raw = record(value);
  const inputTokens =
    count(raw['input_tokens']) +
    (raw['cache_creation_input_tokens'] === undefined
      ? 0
      : count(raw['cache_creation_input_tokens'])) +
    (raw['cache_read_input_tokens'] === undefined ? 0 : count(raw['cache_read_input_tokens']));
  if (!Number.isSafeInteger(inputTokens)) invalid();
  return { inputTokens, outputTokens: count(raw['output_tokens']) };
}

function reason(value: unknown): ProviderFinishReason {
  if (value === 'refusal')
    throw new ProviderError({ provider: 'anthropic', kind: 'content_filtered' });
  if (value === 'end_turn' || value === 'stop_sequence') return 'stop';
  if (value === 'max_tokens') return 'length';
  return invalid();
}

function message(value: unknown, model: string): Record<string, unknown> {
  const raw = record(value);
  if (raw['type'] !== 'message' || raw['role'] !== 'assistant') invalid();
  identity(raw['id']);
  // This bounded profile requires canonical model identifiers. Mutable aliases
  // would otherwise discard the serving identity absent from the core port.
  if (identity(raw['model']) !== model) invalid();
  return raw;
}

function body(request: WireRequest, stream: boolean): Record<string, unknown> {
  const system: { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }[] = [];
  const messages: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const item of request.messages) {
    if (item.role === 'system') {
      if (messages.length)
        throw new ProviderError({ provider: 'anthropic', kind: 'invalid_request' });
      system.push({ type: 'text', text: item.content });
    } else {
      messages.push({ role: item.role, content: item.content });
    }
  }
  if (!messages.length) throw new ProviderError({ provider: 'anthropic', kind: 'invalid_request' });
  const lastSystem = system.at(-1);
  if (request.cacheSystemPrefix && lastSystem) lastSystem.cache_control = { type: 'ephemeral' };
  return {
    model: request.model,
    max_tokens: request.maxOutputTokens,
    messages,
    stream,
    ...(system.length ? { system } : {}),
    ...(request.jsonSchema === undefined
      ? {}
      : { output_config: { format: { type: 'json_schema', schema: request.jsonSchema } } }),
  };
}

function response(value: unknown, model: string): WireResult {
  const raw = message(value, model);
  const finishReason = reason(raw['stop_reason']);
  const content = raw['content'];
  if (!Array.isArray(content) || content.length < 1) invalid();
  const text = content
    .map((value) => {
      const block = record(value);
      if (block['type'] !== 'text') invalid();
      return string(block['text']);
    })
    .join('');
  return { text, finishReason, usage: usage(raw['usage']) };
}

class AnthropicStream implements WireStream {
  private phase: 'initial' | 'content' | 'delta' | 'final' | 'complete' = 'initial';
  private block: number | undefined;
  private nextBlock = 0;
  private text = '';
  private tokens: WireResult['usage'] | undefined;
  private inputUsage: Record<string, unknown> | undefined;
  private finishReason: ProviderFinishReason | undefined;

  constructor(private readonly model: string) {}

  accept(event: string, value: unknown): { text?: string; completed?: WireResult } {
    if (this.phase === 'complete') invalid();
    const raw = record(value);
    if (raw['type'] !== event) invalid();
    if (event === 'error') {
      const type = record(raw['error'])['type'];
      const known = new Map<string, { code?: string; status?: number }>([
        ['rate_limit_error', { code: 'rate_limit_exceeded' }],
        ['billing_error', { code: 'insufficient_quota' }],
        ['api_error', { status: 500 }],
        ['not_found_error', { status: 404 }],
        ['request_too_large', { status: 413 }],
      ]);
      throw normalizeProviderError(
        'anthropic',
        typeof type === 'string' ? (known.get(type) ?? { code: type }) : {},
      );
    }
    if (event === 'ping') return {};
    switch (event) {
      case 'message_start': {
        if (this.phase !== 'initial') invalid();
        const start = message(raw['message'], this.model);
        if (
          !Array.isArray(start['content']) ||
          start['content'].length !== 0 ||
          start['stop_reason'] !== null
        )
          invalid();
        const initialUsage = record(start['usage']);
        this.tokens = usage(initialUsage);
        this.inputUsage = {
          input_tokens: initialUsage['input_tokens'],
          cache_creation_input_tokens: initialUsage['cache_creation_input_tokens'] ?? 0,
          cache_read_input_tokens: initialUsage['cache_read_input_tokens'] ?? 0,
        };
        this.phase = 'content';
        return {};
      }
      case 'content_block_start': {
        if (this.phase !== 'content' || this.block !== undefined) invalid();
        const index = count(raw['index']);
        const content = record(raw['content_block']);
        if (index !== this.nextBlock || content['type'] !== 'text') invalid();
        const text = string(content['text']);
        this.block = index;
        this.nextBlock += 1;
        this.text += text;
        return { text };
      }
      case 'content_block_delta': {
        if (this.phase !== 'content' || this.block === undefined || raw['index'] !== this.block)
          invalid();
        const delta = record(raw['delta']);
        if (delta['type'] !== 'text_delta') invalid();
        const text = string(delta['text']);
        this.text += text;
        return { text };
      }
      case 'content_block_stop': {
        if (this.phase !== 'content' || this.block === undefined || raw['index'] !== this.block)
          invalid();
        this.block = undefined;
        return {};
      }
      case 'message_delta': {
        if (
          this.phase === 'initial' ||
          this.block !== undefined ||
          !this.tokens ||
          !this.inputUsage ||
          !this.nextBlock
        )
          invalid();
        const delta = record(raw['delta']);
        const current = record(raw['usage']);
        const outputTokens = count(current['output_tokens']);
        if (outputTokens < this.tokens.outputTokens) invalid();
        for (const key of [
          'input_tokens',
          'cache_read_input_tokens',
          'cache_creation_input_tokens',
        ]) {
          if (current[key] !== undefined) this.inputUsage[key] = count(current[key]);
        }
        const nextUsage = usage({ ...this.inputUsage, output_tokens: outputTokens });
        if (nextUsage.inputTokens < this.tokens.inputTokens) invalid();
        this.tokens = nextUsage;
        if (delta['stop_reason'] !== null) {
          const terminal = reason(delta['stop_reason']);
          if (this.finishReason !== undefined && terminal !== this.finishReason) invalid();
          this.finishReason = terminal;
          this.phase = 'final';
        } else if (this.phase === 'content') {
          this.phase = 'delta';
        }
        return {};
      }
      case 'message_stop': {
        if (this.phase !== 'final' || !this.tokens || this.finishReason === undefined) invalid();
        this.phase = 'complete';
        return {
          completed: { text: this.text, finishReason: this.finishReason, usage: this.tokens },
        };
      }
      default:
        // New informational event names are permitted by the vendor's versioning policy.
        // Unknown content block/delta kinds above are semantic and remain rejected.
        return {};
    }
  }

  finish(): void {
    if (this.phase !== 'complete') invalid();
  }
}

export const anthropicProtocol: VendorProtocol = {
  provider: 'anthropic',
  origin: 'https://api.anthropic.com',
  path: '/v1/messages',
  headers: (apiKey) => ({ 'x-api-key': apiKey, 'anthropic-version': '2026-10-21' }),
  body,
  response,
  stream: (model) => new AnthropicStream(model),
};
