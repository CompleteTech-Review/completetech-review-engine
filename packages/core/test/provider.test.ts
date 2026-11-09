import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ProviderError,
  ProviderUsageSchema,
  normalizeProviderError,
  parseStructuredOutput,
  validateProviderRequest,
  type ProviderCapabilities,
  type ProviderRequest,
} from '../src/index.js';

const PROVIDER = 'fixture';
const FULL: ProviderCapabilities = { streaming: true, structuredOutput: true };
const TEXT_ONLY: ProviderCapabilities = { streaming: true, structuredOutput: false };

function thrownKind(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof ProviderError ? error.kind : 'not-a-provider-error';
  }
  return 'no-error';
}

const base: ProviderRequest<unknown> = {
  model: 'review-small',
  messages: [{ role: 'user', content: 'Summarize the change.' }],
};

describe('provider request validation', () => {
  it('accepts a well-formed request', () => {
    expect(() => validateProviderRequest(PROVIDER, FULL, base)).not.toThrow();
  });

  it.each<[string, ProviderRequest<unknown>]>([
    ['an empty model alias', { ...base, model: '   ' }],
    ['no messages', { ...base, messages: [] }],
    ['an unknown message role', { ...base, messages: [{ role: 'tool' as 'user', content: 'x' }] }],
    ['an empty message body', { ...base, messages: [{ role: 'user', content: '' }] }],
    ['a zero output budget', { ...base, maxOutputTokens: 0 }],
    ['a fractional output budget', { ...base, maxOutputTokens: 1.5 }],
  ])('rejects %s as invalid_request before any call', (_label, request) => {
    expect(() => validateProviderRequest(PROVIDER, FULL, request)).toThrow(ProviderError);
    try {
      validateProviderRequest(PROVIDER, FULL, request);
    } catch (error) {
      expect((error as ProviderError).kind).toBe('invalid_request');
      expect((error as ProviderError).retryable).toBe(false);
    }
  });

  it('rejects structured output when the adapter does not support it', () => {
    const request: ProviderRequest<{ ok: boolean }> = {
      ...base,
      structuredOutput: { name: 'verdict', schema: z.object({ ok: z.boolean() }) },
    };
    expect(thrownKind(() => validateProviderRequest(PROVIDER, TEXT_ONLY, request))).toBe(
      'invalid_request',
    );
  });
});

describe('normalized provider errors', () => {
  it.each<[string, unknown, string, boolean, number | undefined]>([
    ['HTTP 429', { status: 429 }, 'rate_limited', true, 429],
    ['HTTP 503', { status: 503 }, 'unavailable', true, 503],
    ['HTTP 504', { status: 504 }, 'timeout', true, 504],
    ['HTTP 408', { statusCode: 408 }, 'timeout', true, 408],
    ['HTTP 401', { status: 401 }, 'authentication', false, 401],
    ['HTTP 403', { status: 403 }, 'authentication', false, 403],
    ['HTTP 400', { status: 400 }, 'invalid_request', false, 400],
    ['HTTP 413', { status: 413 }, 'invalid_request', false, 413],
    [
      'an error code of rate_limit_exceeded',
      { code: 'rate_limit_exceeded' },
      'rate_limited',
      true,
      undefined,
    ],
    [
      'an error type of overloaded_error',
      { type: 'overloaded_error' },
      'unavailable',
      true,
      undefined,
    ],
    [
      'a content policy code',
      { status: 400, code: 'content_policy_violation' },
      'content_filtered',
      false,
      400,
    ],
    ['a socket timeout code', { code: 'ETIMEDOUT' }, 'timeout', true, undefined],
    ['a connection reset code', { code: 'ECONNRESET' }, 'unavailable', true, undefined],
    ['a TimeoutError name', { name: 'TimeoutError' }, 'timeout', true, undefined],
    ['an AbortError name', { name: 'AbortError' }, 'cancelled', false, undefined],
    ['an unrecognized object', { message: 'something odd' }, 'unknown', false, undefined],
    ['a thrown string', 'boom', 'unknown', false, undefined],
    ['null', null, 'unknown', false, undefined],
  ])('maps %s', (_label, raw, kind, retryable, statusCode) => {
    const normalized = normalizeProviderError(PROVIDER, raw);
    expect(normalized).toBeInstanceOf(ProviderError);
    expect(normalized.kind).toBe(kind);
    expect(normalized.retryable).toBe(retryable);
    expect(normalized.statusCode).toBe(statusCode);
    expect(normalized.provider).toBe(PROVIDER);
  });

  it('prefers an explicit error code over the HTTP status', () => {
    const normalized = normalizeProviderError(PROVIDER, {
      status: 500,
      code: 'content_filter',
    });
    expect(normalized.kind).toBe('content_filtered');
    expect(normalized.retryable).toBe(false);
  });

  it('returns an existing ProviderError unchanged', () => {
    const original = new ProviderError({ kind: 'timeout', provider: PROVIDER });
    expect(normalizeProviderError('other', original)).toBe(original);
  });

  it('never copies raw provider text into the normalized error', () => {
    const secret = 'SENTINEL-RAW-TEXT-DO-NOT-COPY';
    const normalized = normalizeProviderError(PROVIDER, {
      status: 401,
      message: `invalid key ${secret}`,
      code: 'invalid_api_key',
    });
    expect(normalized.message).not.toContain(secret);
    expect(normalized.message).toBe('fixture call failed: authentication');
    expect(JSON.stringify(normalized)).not.toContain(secret);
    expect(String(normalized.stack ?? '')).not.toContain(secret);
  });
});

describe('structured output parsing', () => {
  const verdict = z.object({ decision: z.enum(['approve', 'block']), score: z.number() });

  it('returns the validated value for conforming JSON', () => {
    expect(parseStructuredOutput(PROVIDER, verdict, '{"decision":"block","score":0.9}')).toEqual({
      decision: 'block',
      score: 0.9,
    });
  });

  it('reports output_invalid for text that is not JSON, without echoing it', () => {
    const modelText = 'I think this is fine, here is prose';
    try {
      parseStructuredOutput(PROVIDER, verdict, modelText);
      expect.unreachable('expected a parse failure');
    } catch (error) {
      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).kind).toBe('output_invalid');
      expect((error as ProviderError).message).not.toContain('prose');
    }
  });

  it('reports output_invalid when JSON does not match the schema', () => {
    expect(
      thrownKind(() => parseStructuredOutput(PROVIDER, verdict, '{"decision":"maybe","score":1}')),
    ).toBe('output_invalid');
  });
});

describe('provider usage', () => {
  it('accepts non-negative integer token counts and rejects others', () => {
    expect(ProviderUsageSchema.safeParse({ inputTokens: 10, outputTokens: 0 }).success).toBe(true);
    expect(ProviderUsageSchema.safeParse({ inputTokens: -1, outputTokens: 0 }).success).toBe(false);
    expect(ProviderUsageSchema.safeParse({ inputTokens: 1.5, outputTokens: 0 }).success).toBe(
      false,
    );
    expect(
      ProviderUsageSchema.safeParse({ inputTokens: 1, outputTokens: 1, extra: 1 }).success,
    ).toBe(false);
  });
});
