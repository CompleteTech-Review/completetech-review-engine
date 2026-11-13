import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * GitHub webhook signature verification (`X-Hub-Signature-256`).
 *
 * GitHub sends `sha256=` followed by the lowercase hex HMAC-SHA256 of the exact raw
 * request body, keyed with the app's webhook secret. This module verifies that value
 * against every configured key. It never reads `X-Hub-Signature` (HMAC-SHA1), never
 * parses or re-serializes the body, and never returns or logs a key, digest or header.
 *
 * Reference: https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
 */

/** Lowercase header name, as Node exposes request headers. */
export const SIGNATURE_256_HEADER = 'x-hub-signature-256';

const DIGEST_BYTES = 32;
/** Exactly `sha256=` and 64 lowercase hex characters. Anything else is malformed. */
const SIGNATURE_PATTERN = /^sha256=([0-9a-f]{64})$/;

/**
 * Verify a raw body against the presented signature for every configured key.
 *
 * Every key is always compared: the loop never stops at the first match, so the work
 * and the call count do not reveal which key matched. A missing, duplicated or
 * malformed header is treated as a failed verification, and so is an empty key list.
 * The comparison is `timingSafeEqual` over 32-byte digests.
 */
export function verifyWebhookSignature(
  keys: readonly string[],
  body: Buffer,
  headerValue: unknown,
): boolean {
  return verifyWebhookSignatureKey(keys, body, headerValue) !== undefined;
}

/** Same all-key pass, returning only the first matching configured generation. */
export function verifyWebhookSignatureKey(
  keys: readonly string[],
  body: Buffer,
  headerValue: unknown,
): number | undefined {
  const presented = parseSignatureHeader(headerValue);
  // A malformed header still runs every comparison, against a fixed zero digest.
  // `presented !== undefined` below stops that digest from ever counting as a match.
  const candidate = presented ?? Buffer.alloc(DIGEST_BYTES);

  let matched: number | undefined;
  for (const [index, key] of keys.entries()) {
    const expected = createHmac('sha256', key).update(body).digest();
    const equal = timingSafeEqual(expected, candidate);
    if (equal && matched === undefined) matched = index;
  }
  return presented === undefined ? undefined : matched;
}

/**
 * Parse the header into a 32-byte digest. Node joins repeated unknown headers with
 * `, `, so a duplicated header fails the pattern as well.
 */
function parseSignatureHeader(value: unknown): Buffer | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const match = SIGNATURE_PATTERN.exec(value);
  const hex = match?.[1];
  return hex === undefined ? undefined : Buffer.from(hex, 'hex');
}
