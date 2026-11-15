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
export function nativeAnthropicError(
  type: unknown,
  status?: number,
  details?: unknown,
): ProviderError {
  const statusCode =
    typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
      ? status
      : undefined;
  // Tier spend exhaustion uses the ordinary rate-limit type. Only the exact
  // documented machine discriminator changes its classification; neither the
  // diagnostic message nor an absent retry-after header proves quota exhaustion.
  const spendExhausted =
    type === 'rate_limit_error' &&
    (statusCode === undefined || statusCode === 429) &&
    details !== null &&
    typeof details === 'object' &&
    !Array.isArray(details) &&
    (details as Record<string, unknown>)['error_code'] === 'enforced_spend_limit_reached';
  const kind = spendExhausted
    ? 'quota_exhausted'
    : ((typeof type === 'string' ? NATIVE_KINDS.get(type) : undefined) ??
      normalizeProviderError('anthropic', { code: type, status }).kind);
  return new ProviderError({
    provider: 'anthropic',
    kind,
    ...(statusCode === undefined ? {} : { statusCode }),
  });
}
