import { createHash } from 'node:crypto';

export interface FingerprintInput {
  readonly agentId: string;
  readonly rule: string;
  readonly file: string;
  readonly line?: number;
}

/**
 * Legacy v1 finding identity. Its line-based encoding is retained for compatibility.
 *
 * Line numbers are part of this identity, so moving a finding changes it.
 * Use v2 with a stable producer-supplied anchor for supported inputs.
 */
export function buildFindingFingerprint(input: FingerprintInput): string {
  const parts = [input.agentId, input.rule, input.file, input.line ?? 0];
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32);
}

/** A producer-owned, versioned semantic identity. Location is not identity. */
export type FindingIdentityV2 =
  readonly ['file', string] | readonly ['source', string, string, string];

export interface FingerprintInputV2 {
  readonly agentId: string;
  readonly rule: string;
  readonly file: string;
  readonly identity: FindingIdentityV2;
}

/** Hash a validated fixed tuple. The producer is responsible for stable anchors. */
export function buildFindingFingerprintV2(input: FingerprintInputV2): string {
  const validString = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= 65536;
  if (
    !input ||
    !validString(input.agentId) ||
    !validString(input.rule) ||
    !validString(input.file)
  ) {
    throw new TypeError('Invalid fingerprint identity');
  }
  const identity: unknown = input.identity;
  if (
    !Array.isArray(identity) ||
    !(
      (identity[0] === 'file' && identity.length === 2) ||
      (identity[0] === 'source' && identity.length === 4)
    ) ||
    !Array.from(identity).every(validString)
  ) {
    throw new TypeError('Invalid fingerprint identity');
  }
  const tuple = ['ctr-finding/v2', input.agentId, input.rule, input.file, [...identity]];
  return createHash('sha256').update(JSON.stringify(tuple)).digest('hex').slice(0, 32);
}
