import { normalizeProviderError, ProviderError, type ProviderErrorKind } from '@ctr/core';
import type { WireResult } from './protocol.js';

export function fail(kind: ProviderErrorKind = 'output_invalid'): never {
  throw new ProviderError({ provider: 'openai', kind });
}
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  return value as Record<string, unknown>;
}
function identity(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.length > 256) fail();
  return value;
}
function nativeError(value: unknown): never {
  const raw = record(value);
  if (raw['code'] === 'server_error') fail('unavailable');
  throw normalizeProviderError('openai', { code: raw['code'] });
}
function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) fail();
  return value;
}
function part(value: unknown): string {
  const raw = record(value);
  if (raw['type'] === 'refusal') fail('content_filtered');
  if (raw['type'] !== 'output_text' || typeof raw['text'] !== 'string') fail();
  // Annotations require a richer port; never silently discard tool evidence.
  if (!Array.isArray(raw['annotations']) || raw['annotations'].length) fail();
  return raw['text'];
}
function item(value: unknown, status: string): Record<string, unknown> {
  const raw = record(value);
  identity(raw['id']);
  if (raw['type'] !== 'message' || raw['role'] !== 'assistant' || raw['status'] !== status) fail();
  return raw;
}
export function response(value: unknown, model: string, limit: number): WireResult {
  const raw = record(value);
  identity(raw['id']);
  if (raw['object'] !== 'response' || raw['model'] !== model || raw['error'] !== null) fail();
  const incomplete = raw['status'] === 'incomplete';
  if (incomplete && record(raw['incomplete_details'])['reason'] === 'content_filter')
    fail('content_filtered');
  if (
    incomplete
      ? record(raw['incomplete_details'])['reason'] !== 'max_output_tokens'
      : raw['status'] !== 'completed' || raw['incomplete_details'] !== null
  )
    fail();
  const output = raw['output'];
  if (!Array.isArray(output) || output.length !== 1) fail();
  const content = item(output[0], incomplete ? 'incomplete' : 'completed')['content'];
  if (!Array.isArray(content) || content.length !== 1) fail();
  const text = part(content[0]);
  const usage = record(raw['usage']);
  const inputTokens = count(usage['input_tokens']);
  const outputTokens = count(usage['output_tokens']);
  if (
    outputTokens > limit ||
    count(usage['total_tokens']) !== inputTokens + outputTokens ||
    !Number.isSafeInteger(inputTokens + outputTokens)
  )
    fail();
  return {
    text,
    finishReason: incomplete ? 'length' : 'stop',
    usage: { inputTokens, outputTokens },
  };
}

/** Single assistant text item. Every lifecycle transition and identity is checked. */
export function streamState(model: string, limit: number) {
  let stage = 0;
  let sequence = -1;
  let responseId = '';
  let itemId = '';
  let itemStatus: 'completed' | 'incomplete' | undefined;
  let text = '';
  let result: WireResult | undefined;
  return {
    accept(event: string, value: unknown): string | undefined {
      const raw = record(value);
      if (result || raw['type'] !== event || count(raw['sequence_number']) !== ++sequence) fail();
      if (event === 'error') {
        // Only machine codes are classified by the adapter; no raw text retained.
        nativeError(raw);
      }
      if (event === 'response.failed') {
        const failed = record(raw['response']);
        if (
          !responseId ||
          failed['id'] !== responseId ||
          failed['model'] !== model ||
          failed['status'] !== 'failed'
        )
          fail();
        nativeError(failed['error']);
      }
      if (event === 'response.refusal.delta' || event === 'response.refusal.done')
        fail('content_filtered');
      if (event === 'response.created' || event === 'response.in_progress') {
        if (stage !== (event === 'response.created' ? 0 : 1)) fail();
        const initial = record(raw['response']);
        if (
          initial['object'] !== 'response' ||
          initial['model'] !== model ||
          initial['status'] !== 'in_progress' ||
          initial['error'] !== null ||
          !Array.isArray(initial['output']) ||
          initial['output'].length
        )
          fail();
        const id = identity(initial['id']);
        if (responseId && responseId !== id) fail();
        responseId = id;
        stage = event === 'response.created' ? 1 : 2;
      } else if (event === 'response.output_item.added') {
        if ((stage !== 1 && stage !== 2) || raw['output_index'] !== 0) fail();
        const added = item(raw['item'], 'in_progress');
        if (!Array.isArray(added['content']) || added['content'].length) fail();
        itemId = identity(added['id']);
        stage = 3;
      } else if (event === 'response.output_item.done') {
        if (stage !== 6 || raw['output_index'] !== 0) fail();
        const done = record(raw['item']);
        if (done['status'] !== 'completed' && done['status'] !== 'incomplete') fail();
        item(done, done['status']);
        if (
          done['id'] !== itemId ||
          !Array.isArray(done['content']) ||
          done['content'].length !== 1 ||
          part(done['content'][0]) !== text
        )
          fail();
        itemStatus = done['status'];
        stage = 7;
      } else if (event === 'response.completed' || event === 'response.incomplete') {
        if (stage !== 7) fail();
        const final = record(raw['response']);
        if (final['id'] !== responseId || `response.${String(final['status'])}` !== event) fail();
        result = response(final, model, limit);
        const finalItem = record((final['output'] as unknown[])[0]);
        if (
          finalItem['id'] !== itemId ||
          finalItem['status'] !== itemStatus ||
          result.text !== text
        )
          fail();
      } else {
        if (raw['item_id'] !== itemId || raw['output_index'] !== 0 || raw['content_index'] !== 0)
          fail();
        if (event === 'response.content_part.added') {
          if (stage !== 3 || part(raw['part']) !== '') fail();
          stage = 4;
        } else if (event === 'response.output_text.delta') {
          if (stage !== 4 || typeof raw['delta'] !== 'string') fail();
          text += raw['delta'];
          return raw['delta'];
        } else if (event === 'response.output_text.done') {
          if (stage !== 4 || raw['text'] !== text) fail();
          stage = 5;
        } else if (event === 'response.content_part.done') {
          if (stage !== 5 || part(raw['part']) !== text) fail();
          stage = 6;
        } else fail();
      }
      return undefined;
    },
    finish(): WireResult {
      if (!result) fail();
      return result;
    },
  };
}
