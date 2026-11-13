import { describe, expect, it } from 'vitest';
import { nativeAnthropicError } from '../src/native-errors.js';

describe('native Anthropic error parity across HTTP and SSE', () => {
  it.each([
    ['invalid_request_error', 400, 'invalid_request', false],
    ['authentication_error', 401, 'authentication', false],
    ['billing_error', 402, 'quota_exhausted', false],
    ['permission_error', 403, 'authentication', false],
    ['not_found_error', 404, 'invalid_request', false],
    ['conflict_error', 409, 'invalid_request', false],
    ['request_too_large', 413, 'invalid_request', false],
    ['rate_limit_error', 429, 'rate_limited', true],
    ['api_error', 500, 'unavailable', true],
    ['timeout_error', 500, 'timeout', true],
    ['timeout_error', 504, 'timeout', true],
    ['overloaded_error', 529, 'unavailable', true],
  ] as const)(
    'maps %s/%s consistently without inventing SSE status',
    (type, status, kind, retryable) => {
      const http = nativeAnthropicError(type, status);
      const sse = nativeAnthropicError(type);
      expect(http).toMatchObject({ provider: 'anthropic', kind, retryable, statusCode: status });
      expect(sse).toMatchObject({ provider: 'anthropic', kind, retryable, statusCode: undefined });
    },
  );

  it('retains a known opaque HTTP status without guessing billing eligibility', () => {
    expect(nativeAnthropicError('unknown-vendor-code', 402)).toMatchObject({
      kind: 'unknown',
      retryable: false,
      statusCode: 402,
    });
  });

  it('uses known status and core codes as a fallback without retaining raw values', () => {
    expect(nativeAnthropicError('future-type', 503)).toMatchObject({ kind: 'unavailable' });
    expect(nativeAnthropicError('insufficient_quota', 429)).toMatchObject({
      kind: 'quota_exhausted',
      retryable: false,
    });
    const error = nativeAnthropicError('synthetic-sensitive-native-type', 450);
    expect(JSON.stringify(error)).not.toContain('synthetic-sensitive');
    expect(error.message).not.toContain('synthetic-sensitive');
    expect(error.cause).toBeUndefined();
    expect(nativeAnthropicError('__proto__').kind).toBe('unknown');
  });
});
