import { ProviderError, type ProviderFinishReason } from '@ctr/core';
import { nativeAnthropicError } from './native-errors.js';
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

type AnthropicUsage = Pick<WireResult, 'usage' | 'cacheUsage'>;

function usage(value: unknown): AnthropicUsage {
  const raw = record(value);
  const input = count(raw['input_tokens']);
  const cacheCreation =
    raw['cache_creation_input_tokens'] === undefined
      ? undefined
      : count(raw['cache_creation_input_tokens']);
  const cacheRead =
    raw['cache_read_input_tokens'] === undefined
      ? undefined
      : count(raw['cache_read_input_tokens']);
  const inputTokens = input + (cacheCreation ?? 0) + (cacheRead ?? 0);
  if (!Number.isSafeInteger(inputTokens)) invalid();
  return {
    usage: { inputTokens, outputTokens: count(raw['output_tokens']) },
    ...(cacheCreation === undefined && cacheRead === undefined
      ? {}
      : {
          cacheUsage: {
            ...(cacheRead === undefined ? {} : { cacheReadInputTokens: cacheRead }),
            ...(cacheCreation === undefined ? {} : { cacheCreationInputTokens: cacheCreation }),
          },
        }),
  };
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
  if (!text.length) invalid();
  return { text, finishReason, ...usage(raw['usage']) };
}

class AnthropicStream implements WireStream {
  private phase: 'initial' | 'content' | 'delta' | 'final' | 'complete' = 'initial';
  private block: number | undefined;
  private nextBlock = 0;
  private text = '';
  private tokens: AnthropicUsage | undefined;
  private inputUsage: Record<string, unknown> | undefined;
  private finishReason: ProviderFinishReason | undefined;

  constructor(private readonly model: string) {}

  accept(event: string, value: unknown): { text?: string; completed?: WireResult } {
    if (this.phase === 'complete') invalid();
    const raw = record(value);
    if (raw['type'] !== event) invalid();
    if (event === 'error') {
      const error = record(raw['error']);
      throw nativeAnthropicError(error['type'], undefined, error['details']);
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
        this.inputUsage = { input_tokens: initialUsage['input_tokens'] };
        for (const key of ['cache_creation_input_tokens', 'cache_read_input_tokens']) {
          if (initialUsage[key] !== undefined) this.inputUsage[key] = initialUsage[key];
        }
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
          (this.phase !== 'content' && this.phase !== 'delta') ||
          this.block !== undefined ||
          !this.tokens ||
          !this.inputUsage
        )
          invalid();
        const delta = record(raw['delta']);
        const current = record(raw['usage']);
        const outputTokens = count(current['output_tokens']);
        if (outputTokens < this.tokens.usage.outputTokens) invalid();
        for (const key of ['cache_read_input_tokens', 'cache_creation_input_tokens']) {
          const previous = this.inputUsage[key];
          const next = current[key];
          if (next !== undefined && previous !== undefined && count(next) < count(previous))
            invalid();
        }
        for (const key of [
          'input_tokens',
          'cache_read_input_tokens',
          'cache_creation_input_tokens',
        ]) {
          if (current[key] !== undefined) this.inputUsage[key] = count(current[key]);
        }
        const nextUsage = usage({ ...this.inputUsage, output_tokens: outputTokens });
        if (nextUsage.usage.inputTokens < this.tokens.usage.inputTokens) invalid();
        this.tokens = nextUsage;
        if (delta['stop_reason'] !== null) {
          const terminal = reason(delta['stop_reason']);
          // A refusal can arrive before any content block. Successful answers
          // must contain actual text, not merely an opened empty block;
          // reason() throws first to preserve upfront refusal classification.
          if (!this.text.length) invalid();
          if (this.finishReason !== undefined && terminal !== this.finishReason) invalid();
          this.finishReason = terminal;
          this.phase = 'final';
        } else if (this.phase === 'content') {
          if (!this.nextBlock) invalid();
          this.phase = 'delta';
        }
        return {};
      }
      case 'message_stop': {
        if (this.phase !== 'final' || !this.tokens || this.finishReason === undefined) invalid();
        this.phase = 'complete';
        return {
          completed: { text: this.text, finishReason: this.finishReason, ...this.tokens },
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
