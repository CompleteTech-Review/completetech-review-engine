import { normalizeProviderError, ProviderError, type ProviderErrorKind } from '@ctr/core';

const NATIVE_KINDS: ReadonlyMap<string, ProviderErrorKind> = new Map([
  ['invalid_request_error', 'invalid_request'],
  ['authentication_error', 'authentication'],
  ['billing_error', 'quota_exhausted'],
  ['permission_error', 'authentication'],
  ['not_found_error', 'invalid_request'],
  ['conflict_error', 'invalid_request'],
  ['request_too_large', 'invalid_request'],
  ['rate_limit_error', 'rate_limited'],
  ['api_error', 'unavailable'],
  ['timeout_error', 'timeout'],
  ['overloaded_error', 'unavailable'],
]);

/** One native mapping for HTTP and SSE; never retain vendor messages or bodies. */
export function nativeAnthropicError(type: unknown, status?: number): ProviderError {
  const statusCode =
    typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
      ? status
      : undefined;
  const kind =
    (typeof type === 'string' ? NATIVE_KINDS.get(type) : undefined) ??
    normalizeProviderError('anthropic', { code: type, status }).kind;
  return new ProviderError({
    provider: 'anthropic',
    kind,
    ...(statusCode === undefined ? {} : { statusCode }),
  });
}
