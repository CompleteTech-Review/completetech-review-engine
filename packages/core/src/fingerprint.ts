import { createHash } from 'node:crypto';

export interface FingerprintInput {
  readonly agentId: string;
  readonly rule: string;
  readonly file: string;
  readonly line?: number;
}

/**
 * Stable finding identity across commits.
 *
 * The fingerprint deliberately excludes the head SHA and message so a finding
 * that survives a push is recognised instead of being re-posted. Line numbers
 * are included only when the finding is line-anchored; callers that track
 * moved lines pass the anchored line, not the raw diff line.
 */
export function buildFindingFingerprint(input: FingerprintInput): string {
  const parts = [input.agentId, input.rule, input.file, input.line ?? 0];
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32);
}
